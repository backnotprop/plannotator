/**
 * The calm moment for a one-time reveal (approval "inbox-feature-reveal", 2026-11-03; first built for the Snooze
 * announcement, approval "inbox-snooze-announce"). The Inbox decides which reveal this page may arm (settings
 * `reveal.next`, packages/shared/inbox/reveals.ts) and spends the claim; the page decides when:
 *
 *  - right after the person LEAVES a thread they had open for `readMs` (5 s) or more (each reveal says which leaves
 *    count: Snooze's thread must still wait on them; the Board's leave must land on the list), or, for a reveal that
 *    takes it (`idle`), once the page is idle (idleClock.ts: no input for 20 s, the tab in front, nothing typed or open),
 *    so a person who keeps a thread open beside the list, and never goes back to the list, still gets the moment;
 *  - the page has been loaded for `pageAgeMs` (60 s) or more, and the list holds enough rows (each reveal's own need);
 *  - no tour, update or other one-time dialog on this load;
 *  - nothing typed or open over the page, no toast up, and the Inbox page settled for `settledMs` (2.5 s): another
 *    thread, project or machine, or a change in the list, starts that wait again.
 *
 * A moment lasts `momentMs`; one that passes without all of that waits for the next leave. A claimed reveal that
 * cannot open yet waits for a free moment (unless the reveal says it no longer holds). Every way out is final: the
 * claim already stamped it (a claim whose answer was lost is sent again with the same key: `claimRevealOnce`). A claim
 * turns nothing on (the owner, 2026-11-04: reveals are opt-in); a feature's dialog offers "Turn it on" and "Not now",
 * and never opens once the settings say the feature is on.
 */
import { useEffect, useRef, useState } from 'react';
import type { InboxListRow, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import { InboxApiError, inboxApi, type InboxRevealClaimId, type InboxRevealId } from './api';
import { LIST_INTRO_SETTLED_MS } from './listIntro';
import type { ListView } from './listView';
import { newUuid } from './uuid';

/** The page's thresholds, ms, shared by every reveal. A test shrinks them (and puts them back). */
export const REVEAL_TIMES = {
  /** The page has been loaded this long. */
  pageAgeMs: 60_000,
  /**
   * The tab icon and the "themes" dialogs' own page age (the owner, 2026-11-10: "Fifteen seconds after the inbox
   * opens"): their moment needs no leave and no stillness (`soonMayClaim`).
   */
  soonPageAgeMs: 15_000,
  /** The thread was open this long before the person left it: they read it. */
  readMs: 5_000,
  /** The Inbox page settled this long, without a break. */
  settledMs: LIST_INTRO_SETTLED_MS,
  /** How long after the leave the moment lasts. */
  momentMs: 15_000,
  /** How often a moment that is held back (something typed, open or toasting) looks again. */
  recheckMs: 700,
  /** A claim whose answer was lost (a network error) is sent again, once, after this long. */
  claimRetryMs: 1_500,
  /** Bro mode's moment: the long agent message was open this long before the person went back to the list. */
  broReadMs: 20_000,
  /** The line is read again this long after the moment the Inbox named, so the moment has passed there too (`useLineLatch`). */
  lineReadSlackMs: 1_000,
  /**
   * A dialog outside the line's hooks (the Board's welcome, the star ask's card) holds the reveals back this long
   * after it showed: the Inbox's gap between two dialogs (shared/inbox/reveals.ts `REVEAL_SPACING_MS`, 40 minutes).
   */
  otherDialogMs: 40 * 60_000,
};

/**
 * The reveals that also take the page's idle moment (idleClock.ts) besides their "back on the list" leave, which a
 * person who keeps a thread open beside the list never makes: App counts idle only while one of them is armed (and
 * the list options' update-day dialog, which waits for the list the same way).
 */
export const IDLE_REVEALS: ReadonlySet<InboxRevealId> = new Set<InboxRevealId>(['view_choice', 'board', 'steps', 'bro', 'grill_me_tip', 'personal_agents', 'priority', 'routines']);

/**
 * App's idle clock runs (`useIdleClock` `enabled`): a reveal that takes idle is armed on this load (`next`, or the view
 * choice `ahead`), or the list options' update-day dialog is due.
 */
export function idleClockArmed(armed: (Pick<RevealArmed, 'next' | 'ahead'> & { aside?: readonly InboxRevealId[] }) | null, listIntroDue: boolean): boolean {
  if (armed === null) return false;
  return (armed.next !== null && IDLE_REVEALS.has(armed.next)) || armed.ahead.some((id) => IDLE_REVEALS.has(id)) || (armed.aside ?? []).some((id) => IDLE_REVEALS.has(id)) || listIntroDue;
}

/**
 * The need of a dialog that opens soon after the page does (the tab icon dialog, the "themes" dialog; the owner,
 * 2026-11-10, after the themes dialog never came up for them: it had waited for 60 s and then for a page left still):
 * the list loaded and not the first-run screen, the page `soonPageAgeMs` (15 s) old, and the tab visible. With `atOnce`
 * (`RevealMomentInput`) that is the whole moment: no thread read and left, and no stillness, so a pointer that never
 * rests does not postpone it. What still holds it back is the at-once path's own guards, the ones Code review's offer
 * has: the Inbox page clear (`clear`), nothing typed or open (`heldBack`), no toast, and the settling wait.
 */
export function soonMayClaim(gate: { listLoaded: boolean; firstRun: boolean }, pageAge: number): boolean {
  return gate.listLoaded && !gate.firstRun && pageAge >= REVEAL_TIMES.soonPageAgeMs && (typeof document === 'undefined' || document.visibilityState === 'visible');
}

/** One visit to a thread: which, and when it opened. */
export interface RevealVisit {
  threadId: string;
  at: number;
}

/** A moment: the visit just left (or the thread open when the page went idle, '' for none). */
interface RevealMoment extends RevealVisit {
  /** Made by the idle clock: any input ends it while it is not claimed yet. */
  idle?: boolean;
}

export type RevealStage = 'none' | 'claimed' | 'open' | 'shown';

export interface RevealMomentInput {
  /** This load may still show it (armed, nothing blocking). False ends the watch. */
  wanted: boolean;
  /** The thread open now (the route's), or null. */
  thread: string | null;
  /** The rows of the list (every section; the Snoozed band apart). */
  rows: readonly InboxListRow[];
  /** The Inbox page with nothing over it (listIntro.ts `listIntroPageClear`). */
  clear: boolean;
  /** What restarts the settling wait: the thread, project and machine on screen. */
  place: string;
  /** Something typed or open over the page. */
  heldBack: () => boolean;
  /** A toast is up (never cover an Undo). */
  toast: boolean;
  /** Leaving `visit` (its row as the list has it now) for `next` (the thread open now, or null) makes the moment. */
  leaveCounts: (visit: RevealVisit, now: number, row: InboxListRow | null, next: string | null) => boolean;
  /** At a settled moment: the page may claim now (checked once per moment; false drops it). */
  mayClaim: (pageAge: number) => boolean;
  /** The thread just left still makes the reveal true: checked before the claim and before the opening. */
  holds: (threadId: string) => boolean;
  /** Spend the claim: true only for the first claim ever. */
  claim: () => Promise<boolean>;
  /**
   * The moment needs no leave: it is now, while the page is clear (and again each time one lapses). Code review's
   * day-0 offer (codeReviewOffer.ts): "show up like immediately", still after the settling wait and never over
   * something typed or open.
   */
  atOnce?: boolean;
  /**
   * The page is idle now (idleClock.ts `useIdleClock`), for a reveal that takes idle as a moment besides its leave.
   * One moment per idle spell, once the page is `pageAgeMs` old; input before the claim ends it.
   */
  idle?: boolean;
  /** At an idle moment: the thread open now (null: none) makes it (Bro mode's long message). Absent: any. */
  idleCounts?: (thread: string | null) => boolean;
}

/** A row's state in the list, for "the list settled": ids, sections and what is unseen. */
function listKey(rows: readonly InboxListRow[]): string {
  return rows.map((row) => `${row.thread_id}:${row.section}:${row.unseen}`).join('|');
}

/**
 * The leave tracker, the settling wait, the claim and the opening, for one reveal. `target`: the thread just left.
 */
/**
 * Another one-time dialog showed on this load a moment ago (the Board's first visit, the star ask's card): App's
 * `revealBlocked` reads it, so the reveals hold back for the gap (`REVEAL_TIMES.otherDialogMs`; until 2026-11-09, for
 * the rest of the load). Nothing is stamped here.
 */
let otherOneTimeDialogAt: number | null = null;
export function noteOneTimeDialogShown(): void {
  otherOneTimeDialogAt = Date.now();
}
export function oneTimeDialogShownThisLoad(): boolean {
  return otherOneTimeDialogAt !== null && Date.now() - otherOneTimeDialogAt < REVEAL_TIMES.otherDialogMs;
}
/** A test starts each case as a fresh load. */
export function resetOneTimeDialogShownForTests(): void {
  otherOneTimeDialogAt = null;
}

export function useRevealMoment(input: RevealMomentInput) {
  const [stage, setStage] = useState<RevealStage>('none');
  const [moment, setMoment] = useState<RevealMoment | null>(null);
  const [ageTick, setAgeTick] = useState(0);
  const idleSpent = useRef(false);
  const [target, setTarget] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);
  const loadAt = useRef(Date.now());
  const asked = useRef(false);
  const visit = useRef<RevealVisit | null>(null);
  const latest = useRef(input);
  latest.current = input;
  const watching = input.wanted && stage === 'none' && !asked.current;

  // Each change of the open thread: leaving one that counts makes the moment.
  useEffect(() => {
    const now = Date.now();
    const left = visit.current;
    visit.current = input.thread ? { threadId: input.thread, at: now } : null;
    if (!left || left.threadId === input.thread || !watching) return;
    const row = latest.current.rows.find((r) => r.thread_id === left.threadId) ?? null;
    if (latest.current.leaveCounts(left, now, row, input.thread)) setMoment({ threadId: left.threadId, at: now });
    // `watching` is read, not watched: a visit is what changes it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input.thread]);

  // A moment that needs no leave (`atOnce`): now, and again once one lapses or a gate drops it.
  const atOnce = input.atOnce === true;
  useEffect(() => {
    if (!atOnce || !watching || moment) return;
    setMoment({ threadId: latest.current.thread ?? '', at: Date.now() });
  }, [atOnce, watching, moment]);

  // An idle spell (`idle`): one moment, once the page is old enough; input before the claim ends it.
  const idleNow = input.idle === true;
  useEffect(() => {
    if (!idleNow) {
      idleSpent.current = false;
      setMoment((current) => (current?.idle ? null : current));
      return;
    }
    if (!watching || moment || idleSpent.current) return;
    const young = loadAt.current + REVEAL_TIMES.pageAgeMs - Date.now();
    if (young > 0) {
      const timer = setTimeout(() => setAgeTick((n) => n + 1), young);
      return () => clearTimeout(timer);
    }
    const thread = latest.current.thread;
    if (latest.current.idleCounts && !latest.current.idleCounts(thread)) return;
    idleSpent.current = true;
    setMoment({ threadId: thread ?? '', at: Date.now(), idle: true });
  }, [idleNow, watching, moment, ageTick]);

  // A moment lasts so long.
  useEffect(() => {
    if (!moment) return;
    const timer = setTimeout(() => setMoment(null), Math.max(0, moment.at + REVEAL_TIMES.momentMs - Date.now()));
    return () => clearTimeout(timer);
  }, [moment]);

  // The settling wait, from the moment, again after each change of place or list. The list's key is only read while
  // the wait can run: built on every draw, it walked every row of the list for each of the reveals.
  const key = moment && input.clear && watching ? listKey(input.rows) : '';
  useEffect(() => {
    setSettled(false);
    if (!moment || !input.clear || !watching) return;
    const timer = setTimeout(() => setSettled(true), REVEAL_TIMES.settledMs);
    return () => clearTimeout(timer);
  }, [moment, input.clear, input.place, key, watching]);

  // Settled at a moment: the gate decides once (a moment that fails it is dropped, and the next leave is the next
  // chance); something typed, open or toasting only makes it wait, while the moment lasts.
  const ready = settled && moment !== null && watching;
  useEffect(() => {
    if (!ready || !moment) return;
    const step = () => {
      const now = latest.current;
      if (asked.current) return true;
      if (now.heldBack() || now.toast) return false;
      if (!now.mayClaim(Date.now() - loadAt.current) || !now.holds(moment.threadId)) {
        setMoment(null);
        return true;
      }
      asked.current = true;
      setTarget(moment.threadId);
      now
        .claim()
        .then((show) => setStage(show ? 'claimed' : 'shown'))
        .catch(() => setStage('shown'));
      return true;
    };
    if (step()) return;
    const timer = setInterval(() => {
      if (step()) clearInterval(timer);
    }, REVEAL_TIMES.recheckMs);
    return () => clearInterval(timer);
  }, [ready, moment]);

  // Claimed: it opens once the page is free; never once the reveal no longer holds (it is spent either way).
  const claimed = stage === 'claimed';
  useEffect(() => {
    if (!claimed) return;
    const step = () => {
      const now = latest.current;
      if (target === null || !now.holds(target)) {
        setStage('shown');
        return true;
      }
      if (now.heldBack() || now.toast || !now.clear) return false;
      setStage('open');
      return true;
    };
    if (step()) return;
    const timer = setInterval(() => {
      if (step()) clearInterval(timer);
    }, REVEAL_TIMES.recheckMs);
    return () => clearInterval(timer);
  }, [claimed]);

  return { stage, target, close: () => setStage('shown') };
}

/**
 * Never while a question waits in the open thread (approval "inbox-one-time-dialogs"): the thread open now has an open
 * question or action item for the person. Every one-time dialog of the Inbox holds back on it.
 */
export function openThreadAsks(rows: readonly InboxListRow[], thread: string | null): boolean {
  if (!thread) return false;
  const row = rows.find((r) => r.thread_id === thread);
  return !!row && !row.snoozed && row.questions.open > 0;
}

/** What a dialog's moment may read about a thread the person had open: who wrote how much. */
export interface RevealThreadFacts {
  /** The most messages one agent session wrote in it. */
  mostFromOneAgent: number;
  /** Words in its last agent message. */
  lastAgentWords: number;
  /** Question blocks the person answered in it: an answer sent at its latest revision, not a skip. */
  answered: number;
}

const threadFacts = new Map<string, RevealThreadFacts>();

/** A thread as the window loaded it: its facts are kept for the moment its leave makes (App calls this). */
export function noteRevealThread(thread: InboxThread): void {
  const counts = new Map<string, number>();
  let lastAgentWords = 0;
  let answered = 0;
  for (const message of thread.messages) {
    if (message.author.kind !== 'agent') continue;
    for (const question of message.questions ?? []) if (revealQuestionAnswered(question)) answered += 1;
    const who = `${message.author.host ?? ''}\0${message.author.session ?? message.author.name ?? ''}`;
    counts.set(who, (counts.get(who) ?? 0) + 1);
    const body = message.body.trim();
    lastAgentWords = body === '' ? 0 : body.split(/\s+/).length;
  }
  threadFacts.set(thread.thread_id, { mostFromOneAgent: Math.max(0, ...counts.values()), lastAgentWords, answered });
}

/**
 * The person answered this question block (the server's rule, shared/inbox/grill-me-tip.ts `grillMeTipAnswered`): an
 * answer sent at its latest revision, not a skip; never an action item, nor a replaced or set-aside question.
 */
function revealQuestionAnswered(question: InboxQuestion): boolean {
  if (question.kind === 'action' || question.superseded_by || question.set_aside_at) return false;
  const answer = question.answer;
  return !!answer && !answer.skipped && question.revision > 0 && question.sent_revision === question.revision;
}

/** What the window knows of a thread it loaded on this page, or null. */
export function revealThreadFactsOf(threadId: string): RevealThreadFacts | null {
  return threadFacts.get(threadId) ?? null;
}

/** What a load arms, from one settings read (`useLineLatch` keeps it): the reveal that is next, and whether that is Snooze's announcement. */
export interface RevealArmed {
  next: InboxRevealId | null;
  /** Snooze's own `due`, armed only while it is next. */
  snoozeDue: boolean;
  /** The offers this load may also arm, each at its own moment (settings `reveal.ahead`: List view). */
  ahead: readonly InboxRevealId[];
  /** Armed beside `next`, outside the line's order (settings `reveal.aside`: the star ask). */
  aside: readonly InboxRevealId[];
}

/**
 * The load's latch (App): only `reveal.next` is armed. An older Inbox reports no queue (no `reveal`): its Snooze rule
 * alone, and never the Board.
 */
export function revealArmed(settings: { reveal?: { next: RevealArmed['next']; ahead?: readonly InboxRevealId[]; aside?: readonly InboxRevealId[] }; snooze_intro?: { due: boolean } }): RevealArmed {
  const snoozeDue = settings.snooze_intro?.due === true;
  const next = settings.reveal ? settings.reveal.next : snoozeDue ? 'snooze' : null;
  return { next, snoozeDue: snoozeDue && next === 'snooze', ahead: settings.reveal?.ahead ?? [], aside: settings.reveal?.aside ?? [] };
}

/**
 * What a load arms of the line (App's latch), and the one timer that keeps it true on a tab left loaded.
 *
 * The line moves while a tab stays loaded: the gap after a dialog ends, tenure passes. A latch read once at load left
 * a tab that began while the line was held arming nothing for the rest of its life (the owner, 2026-11-09). So:
 *
 *  - The latch is the newest settings read, each time one arrives (the page reads settings on its event stream for
 *    other reasons anyway). `frozen` (the tour or an update was on screen on this load) keeps the first read, as before.
 *  - No polling. The Inbox says when a date can next change the line (settings `reveal.again_in`, shared/inbox/reveals.ts
 *    `revealAgainAt`: the end of the gap, of a Not now's three days, of a tenure); App keeps it as a time on the
 *    page's clock (`againAt`). One timeout waits for that moment and then calls `reread` once; the read's answer
 *    brings the next moment, or none. With no moment ahead nothing is scheduled at all.
 *  - The timeout exists only while the tab is visible: hidden (or the page going away, `pagehide`) clears it, and
 *    coming back in front arms it again, at once when the moment has passed. Unmounting clears it and both listeners.
 *
 * The Inbox still decides every claim (the gap; three days after a Not now).
 */
export function useLineLatch<T>(input: { read: T | null; frozen: boolean; againAt: number | null; reread: () => void }): T | null {
  const held = useRef<T | null>(null);
  if (input.read !== null && (held.current === null || !input.frozen)) held.current = input.read;
  const reread = useRef(input.reread);
  reread.current = input.reread;
  const againAt = held.current !== null && !input.frozen ? input.againAt : null;
  useEffect(() => {
    if (againAt === null) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clear = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const arm = () => {
      clear();
      if (document.visibilityState !== 'visible') return;
      timer = setTimeout(
        () => {
          timer = null;
          reread.current();
        },
        Math.max(0, againAt - Date.now()) + REVEAL_TIMES.lineReadSlackMs,
      );
    };
    arm();
    document.addEventListener('visibilitychange', arm);
    window.addEventListener('pagehide', clear);
    return () => {
      clear();
      document.removeEventListener('visibilitychange', arm);
      window.removeEventListener('pagehide', clear);
    };
  }, [againAt]);
  return held.current;
}

/** The Board reveal's need: the list holds this many rows or more (the approval: "the list has 5 rows or more"). */
export const BOARD_REVEAL_MIN_ROWS = 5;
/** And they are in this many projects or more (approval "inbox-one-time-dialogs": "5+ open threads, 2+ projects"). */
export const BOARD_REVEAL_MIN_PROJECTS = 2;
/** The Checklist's moment: the thread just left has this many messages or more from one agent ("a long agent run"). */
export const STEPS_REVEAL_MIN_RUN = 5;

/** What one load knows for the Board reveal (`due`: the load's latch, `useLineLatch`) and what holds now. */
export interface BoardRevealInput {
  /** The Inbox has the Board next for this page (settings `reveal.next === 'board'`), as the load's latch holds it. */
  due: boolean;
  listLoaded: boolean;
  firstRun: boolean;
  /** The tour, an update or another one-time dialog was on screen (or due) on this load. */
  blocked: boolean;
  rows: readonly InboxListRow[];
  toast: boolean;
  thread: string | null;
  clear: boolean;
  place: string;
  heldBack: () => boolean;
  /** The settings say the Board is on (live, `event: capabilities`): the offer no longer opens. */
  on?: boolean;
  /** The claim's answer says the Board is on (another tab or device turned it on): the sidebar's row shows now. */
  onBoardOn: () => void;
  /** The page is idle (idleClock.ts): also its moment, so a thread kept open beside the list never keeps it away. */
  idle?: boolean;
}

type RevealClaimAnswer = Awaited<ReturnType<typeof inboxApi.claimReveal>>;

/**
 * Claim a reveal, safe to repeat: the page's `key` goes with it and the Inbox keeps it with the stamp, so a claim whose
 * answer was lost (the phone's network dropped after the Inbox stamped it) is sent again, once, and is shown it again.
 * An answer from the Inbox (any status) is final; another window's or device's key still gets `show: false`.
 */
export async function claimRevealOnce(id: InboxRevealClaimId, key: string, step?: 'hold' | 'keep' | 'seen'): Promise<RevealClaimAnswer> {
  try {
    return await inboxApi.claimReveal(id, key, undefined, step);
  } catch (cause) {
    if (cause instanceof InboxApiError) throw cause;
    await new Promise((resolve) => setTimeout(resolve, REVEAL_TIMES.claimRetryMs));
    return inboxApi.claimReveal(id, key, undefined, step);
  }
}

/**
 * Leaving a thread counts for the Board when it was open long enough to read and the person went back to the list
 * (not on to another thread).
 */
export function boardRevealLeaveCounts(visit: RevealVisit, now: number, next: string | null): boolean {
  return next === null && now - visit.at >= REVEAL_TIMES.readMs;
}

/** At a settled moment: the list is loaded and not the first-run screen, the page old enough, and the list long enough. */
export function boardRevealMayClaim(gate: Pick<BoardRevealInput, 'due' | 'blocked' | 'listLoaded' | 'firstRun' | 'rows'>, pageAge: number): boolean {
  if (!gate.due || gate.blocked || !gate.listLoaded || gate.firstRun) return false;
  if (pageAge < REVEAL_TIMES.pageAgeMs || gate.rows.length < BOARD_REVEAL_MIN_ROWS) return false;
  return new Set(gate.rows.map((row) => row.project.id)).size >= BOARD_REVEAL_MIN_PROJECTS;
}

/** The Checklist's own gate: the Board's, without its two projects (approval "inbox-checklist-reveal": 5 rows). */
function stepsRevealMayClaim(gate: Pick<BoardRevealInput, 'due' | 'blocked' | 'listLoaded' | 'firstRun' | 'rows'>, pageAge: number): boolean {
  if (!gate.due || gate.blocked || !gate.listLoaded || gate.firstRun) return false;
  return pageAge >= REVEAL_TIMES.pageAgeMs && gate.rows.length >= BOARD_REVEAL_MIN_ROWS;
}

/**
 * Leaving a thread counts for the Checklist when the Board's leave does and one agent sent `STEPS_REVEAL_MIN_RUN`
 * messages or more in it (approval "inbox-one-time-dialogs": "just left a thread where one agent sent 5+ messages").
 */
export function stepsRevealLeaveCounts(visit: RevealVisit, now: number, next: string | null): boolean {
  return boardRevealLeaveCounts(visit, now, next) && (revealThreadFactsOf(visit.threadId)?.mostFromOneAgent ?? 0) >= STEPS_REVEAL_MIN_RUN;
}

/** The Checklist's idle moment: the page idle on a thread where one agent sent `STEPS_REVEAL_MIN_RUN` messages or more. */
export function stepsRevealIdleCounts(thread: string | null): boolean {
  return thread !== null && (revealThreadFactsOf(thread)?.mostFromOneAgent ?? 0) >= STEPS_REVEAL_MIN_RUN;
}

/** Bro mode's moment: the last agent message of the thread left has this many words or more. */
export const BRO_REVEAL_MIN_WORDS = 150;

/**
 * Leaving a thread counts for the Bro mode offer when the person goes back to the list after `REVEAL_TIMES.broReadMs`
 * (20 s) or more on a thread whose last agent message has `BRO_REVEAL_MIN_WORDS` or more (approval
 * "inbox-one-time-dialogs": "Back on the list after a 150+ word agent message, open 20 s+").
 */
export function broRevealLeaveCounts(visit: RevealVisit, now: number, next: string | null): boolean {
  return next === null && now - visit.at >= REVEAL_TIMES.broReadMs && (revealThreadFactsOf(visit.threadId)?.lastAgentWords ?? 0) >= BRO_REVEAL_MIN_WORDS;
}

/**
 * Bro mode's idle moment: the page idle (no input for the idle clock's 20 s, so the message was open that long) on a
 * thread whose last agent message has `BRO_REVEAL_MIN_WORDS` or more.
 */
export function broRevealIdleCounts(thread: string | null): boolean {
  return thread !== null && (revealThreadFactsOf(thread)?.lastAgentWords ?? 0) >= BRO_REVEAL_MIN_WORDS;
}

/**
 * The grill-me tip's moment (Bro mode's two moments, keyed to answering): back on the list after
 * `REVEAL_TIMES.readMs` (5 s) or more on a thread where the person answered a question block (the thread as this page
 * last loaded it). The Inbox decides who (shared/inbox/grill-me-tip.ts `revealGrillMeGap`).
 */
export function grillMeTipLeaveCounts(visit: RevealVisit, now: number, next: string | null): boolean {
  return next === null && now - visit.at >= REVEAL_TIMES.readMs && (revealThreadFactsOf(visit.threadId)?.answered ?? 0) > 0;
}

/** The grill-me tip's idle moment: the page idle (20 s, idleClock.ts) on a thread where the person answered a question block. */
export function grillMeTipIdleCounts(thread: string | null): boolean {
  return thread !== null && (revealThreadFactsOf(thread)?.answered ?? 0) > 0;
}

/**
 * The Board reveal: at the calm moment it claims `board` (the claim only stamps it), then opens the Board's existing
 * first-visit dialog (`BoardIntro`) as an offer: "Turn it on" or "Not now" (the owner, 2026-11-04: opt-in).
 */
export function useBoardReveal(input: BoardRevealInput) {
  const latest = useRef(input);
  latest.current = input;
  const key = useRef<string | null>(null);
  return useRevealMoment({
    wanted: input.due && !input.blocked,
    thread: input.thread,
    rows: input.rows,
    clear: input.clear,
    place: input.place,
    heldBack: input.heldBack,
    toast: input.toast,
    leaveCounts: (visit, now, _row, next) => boardRevealLeaveCounts(visit, now, next),
    idle: input.idle,
    mayClaim: (pageAge) => boardRevealMayClaim(latest.current, pageAge),
    // Turned on meanwhile (Settings here, or another window or device): the offer no longer applies.
    holds: () => !latest.current.on,
    claim: async () => {
      key.current ??= newUuid();
      const answer = await claimRevealOnce('board', key.current);
      // The claim turns nothing on; the answer only reports a Board turned on elsewhere, so its row shows now.
      if (answer.board?.on) latest.current.onBoardOn();
      return answer.show;
    },
  });
}

/** What one load knows for the Checklist reveal: the Board's (`on`: the settings say the Checklist is on). */
export interface StepsRevealInput extends Omit<BoardRevealInput, 'onBoardOn'> {
  /** The claim's answer says the Checklist is on (another tab or device turned it on). */
  onStepsOn: () => void;
}

/**
 * The Checklist reveal (approval "inbox-checklist-reveal", 2026-11-04): the Board's calm moment and gate (back on
 * the list after reading a thread, 60 s into the page, 5 rows or more), and the thread just left was a long agent run
 * (approval "inbox-one-time-dialogs"). The claim only stamps it; the page opens `ChecklistIntro`, whose "Turn it on"
 * turns the Checklist on.
 */
export function useStepsReveal(input: StepsRevealInput) {
  const latest = useRef(input);
  latest.current = input;
  const key = useRef<string | null>(null);
  return useRevealMoment({
    wanted: input.due && !input.blocked,
    thread: input.thread,
    rows: input.rows,
    clear: input.clear,
    place: input.place,
    heldBack: input.heldBack,
    toast: input.toast,
    leaveCounts: (visit, now, _row, next) => stepsRevealLeaveCounts(visit, now, next),
    idle: input.idle,
    idleCounts: stepsRevealIdleCounts,
    mayClaim: (pageAge) => stepsRevealMayClaim(latest.current, pageAge),
    holds: () => !latest.current.on,
    claim: async () => {
      key.current ??= newUuid();
      const answer = await claimRevealOnce('steps', key.current);
      if (answer.steps?.on) latest.current.onStepsOn();
      return answer.show;
    },
  });
}

/** What a registered offer of the line brings: its id, its moment and its need (the line does the rest). */
export interface LineRevealInput {
  /** Its id in the line (`INBOX_REVEALS`, and `lineOffers` on the server). */
  id: Exclude<InboxRevealClaimId, 'snooze' | 'agent_note' | 'launch_tip' | 'sidebar_tip' | 'band_tip' | 'search_tip' | 'ticks_tip' | 'swarm_tip'>;
  /**
   * The Inbox has it for this page, as the load's latch holds it (`useLineLatch`): `reveal.next === id`, or (an `ahead` offer such as List view)
   * `reveal.ahead` names it, so it goes at its own moment even while another offer is next.
   */
  due: boolean;
  /** The tour, an update or another one-time dialog was on screen (or due) on this load. */
  blocked: boolean;
  thread: string | null;
  rows: readonly InboxListRow[];
  clear: boolean;
  place: string;
  /** Something typed or open over the page, or a question waiting in the open thread (App's `oneTimeHeldBack`). */
  heldBack: () => boolean;
  toast: boolean;
  /** Its moment: leaving `visit` (its row now) for `next` (null: back on the list). */
  leaveCounts: (visit: RevealVisit, now: number, row: InboxListRow | null, next: string | null) => boolean;
  /** Its need at a settled moment (the list, the page's age). */
  mayClaim: (pageAge: number) => boolean;
  /** Still worth showing (its feature not turned on meanwhile). */
  holds: () => boolean;
  /** Its moment needs no leave: as soon as the page is clear (`RevealMomentInput.atOnce`). */
  atOnce?: boolean;
  /** The page is idle (idleClock.ts): also its moment (`RevealMomentInput.idle`). */
  idle?: boolean;
  /** At an idle moment: the thread open now makes it (`RevealMomentInput.idleCounts`). Absent: any. */
  idleCounts?: (thread: string | null) => boolean;
}

/**
 * A registered offer of the line (approval "inbox-one-time-dialogs"; Bro mode and List view register this way): its
 * own moment and need, the shared calm moment (`useRevealMoment`), and the line's claim (`POST /api/inbox/reveal`,
 * safe to repeat with the page's key). Its dialog's Not now calls `inboxApi.revealNotNow(id)`.
 */
export function useLineReveal(input: LineRevealInput) {
  const latest = useRef(input);
  latest.current = input;
  const key = useRef<string | null>(null);
  return useRevealMoment({
    wanted: input.due && !input.blocked,
    thread: input.thread,
    rows: input.rows,
    clear: input.clear,
    place: input.place,
    heldBack: input.heldBack,
    toast: input.toast,
    leaveCounts: (visit, now, row, next) => latest.current.leaveCounts(visit, now, row, next),
    mayClaim: (pageAge) => latest.current.mayClaim(pageAge),
    holds: () => latest.current.holds(),
    claim: async () => {
      key.current ??= newUuid();
      return (await claimRevealOnce(latest.current.id, key.current)).show;
    },
    atOnce: input.atOnce,
    idle: input.idle,
    idleCounts: input.idleCounts ? (thread) => latest.current.idleCounts?.(thread) ?? true : undefined,
  });
}

/** What one load knows for the "Star the repo" ask (approval "star-ask"): the Board's inputs, without its switch. */
export type StarRevealInput = Omit<BoardRevealInput, 'onBoardOn' | 'on'>;

/**
 * Leaving a thread counts for the star ask when it was open long enough to read (the proposal: "just after the person
 * leaves a thread they read for 5 s or more"), back on the list or on to another thread.
 */
export function starRevealLeaveCounts(visit: RevealVisit, now: number): boolean {
  return now - visit.at >= REVEAL_TIMES.readMs;
}

/** At a settled moment: the list is loaded and not the first-run screen, and the page has been open 60 s or more. */
export function starRevealMayClaim(gate: Pick<StarRevealInput, 'due' | 'blocked' | 'listLoaded' | 'firstRun'>, pageAge: number): boolean {
  return gate.due && !gate.blocked && gate.listLoaded && !gate.firstRun && pageAge >= REVEAL_TIMES.pageAgeMs;
}

/**
 * The "Star the repo" ask (approval "star-ask", 2026-11-06; packages/shared/star-ask.ts): last in the line, at the
 * shared calm moment. Its claim (`claimReveal('star')`) runs the already-starred check on the Inbox and answers
 * whether the button stars with gh (`canStar`) or is a link; the page then shows the corner card (`StarAskCard`).
 */
export function useStarReveal(input: StarRevealInput) {
  const latest = useRef(input);
  latest.current = input;
  const key = useRef<string | null>(null);
  const [canStar, setCanStar] = useState(false);
  const moment = useRevealMoment({
    wanted: input.due && !input.blocked,
    thread: input.thread,
    rows: input.rows,
    clear: input.clear,
    place: input.place,
    heldBack: input.heldBack,
    toast: input.toast,
    leaveCounts: (visit, now) => starRevealLeaveCounts(visit, now),
    mayClaim: (pageAge) => starRevealMayClaim(latest.current, pageAge),
    holds: () => true,
    claim: async () => {
      key.current ??= newUuid();
      const answer = await claimRevealOnce('star', key.current);
      setCanStar(answer.star?.can_star === true);
      return answer.show;
    },
  });
  // The card is up: the other reveals hold back for the gap (App's `revealBlocked`, `REVEAL_TIMES.otherDialogMs`); the Inbox keeps the same gap from its stamp.
  useEffect(() => {
    if (moment.stage === 'open') noteOneTimeDialogShown();
  }, [moment.stage]);
  return { ...moment, canStar };
}

/**
 * Who "Which view do you prefer?" is for (reveals.ts `view_choice`), read on the page because the view is each
 * browser's own: everyone once, but someone already on the Agents view. NOT DECIDED YET (a switch): to offer it to
 * people on Agents too, return true here; the dialog then marks Agents "In use" for them.
 */
export function viewChoiceWanted(view: ListView): boolean {
  return view !== 'agents';
}

/**
 * The view choice's moment: leaving a thread for the list itself (not for another thread). The page going idle is
 * its moment too, in every layout (App passes `idle`): someone who keeps a thread open beside the list never leaves
 * to it (the owner, 2026-11-08).
 */
export function viewChoiceRevealLeaveCounts(next: string | null): boolean {
  return next === null;
}

/** What the view choice's need reads at a settled moment. */
export interface ViewChoiceRevealGate {
  listLoaded: boolean;
  firstRun: boolean;
  /** The view the list draws now (`viewChoiceWanted`). */
  view: ListView;
}

/**
 * The view choice's need: the list loaded and not the first-run screen, the page old enough, and the dialog for this
 * view (`viewChoiceWanted`). The line decides the day (`reveal.next`, or `reveal.ahead` at its moment).
 */
export function viewChoiceRevealMayClaim(gate: ViewChoiceRevealGate, pageAge: number): boolean {
  return gate.listLoaded && !gate.firstRun && viewChoiceWanted(gate.view) && pageAge >= REVEAL_TIMES.pageAgeMs;
}

/**
 * Where the view choice may open: the Inbox page clear and the list itself (no thread open), or any thread while the
 * page is idle (the thread kept open beside the list, or a phone's thread).
 */
export function viewChoiceRevealClear(pageClear: boolean, thread: string | null, idle: boolean): boolean {
  return pageClear && (thread === null || idle);
}
