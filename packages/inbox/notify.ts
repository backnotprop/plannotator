/**
 * Browser notifications from the open Inbox page (record 6.x; owner Q8: the
 * page first on every platform, the Mac helper later; approval
 * "inbox-notify-every-thread", 2026-10-15).
 *
 * With Decision mode on, the global decision queue drives question notices and their sound,
 * including questions passed up later and those on linked machines. Otherwise, questions and
 * new threads use the event stream: a new thread an agent starts (always, the tab in front
 * or not), and a new question in an agent's message (a `Stopped:` line, a
 * `Holds up:` line or any other question), unless it is one the
 * person sees arrive (`personSees`). Plain news in an existing thread never
 * notifies. Thread notifications share one tag, so the browser shows one
 * at a time. The page keeps the threads of the current burst: with one, the
 * banner names the project, the agent and the subject, and a click opens that
 * thread; with more, the burst becomes one notice, "3 waiting in 2 projects",
 * and a click opens the list. Away, a burst lasts until the tab comes to the
 * front; in front, notices within `FRONT_BURST_MS` of each other are one.
 * Several Inbox tabs raise each item once: a tab in front raises it, else
 * the first tab to claim it (`claimNotices`). A notice is silent only when
 * the Inbox's bell rang for it.
 *
 * The settings live on the Inbox server (config.json), not in localStorage:
 * the permission is per origin and the Inbox can move to another port, so
 * "Not now" and "on" must not depend on the origin.
 */

import { onListAsked, tellListAsked } from './listAsked';
import { setThisWindowId, windowStamp } from './thisWindow';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { InboxAuthor, InboxListRow, InboxMessage, InboxNotifyReach, InboxSectionId } from '@plannotator/core/inbox-types';
import { inboxRowInDone } from '@plannotator/core/inbox-types';
import { inboxPermissionCommandLine, isInboxPermissionSession } from '@plannotator/core/inbox-permission';
import { inboxQuestionWaitsForList, parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import { INBOX_TURN_FAILED_WORDS } from '@plannotator/core/inbox-run-line';
import { inboxApi, type InboxEvent, type ListModel, type NotificationSettings } from './api';
import { AWAY_QUIET_MS, createAwayQuestions } from './awayQuestions';
import { broughtBack } from './broughtBack';
import { machineState } from './data/heard';
import { formatCount, plural } from './format';
import { machineOf } from './inboxUrl';
import { authorName, rowWho } from './scriptAuthor';
import { pageInFront } from './sound';
import { RANG_FOR_NOTHING, RING_LOCK_MS, type RangFor, type RingNews } from './soundRing';
import { inboxEventsServedBy } from './sharedEvents';
import { signalNotificationClick } from './history';
import { gestured } from './recentActs';
import { onThreadTabChange, openInOwnTab, threadTabNow } from './threadTab';

/** Thread alerts replace each other. An ordinary update must not replace the open queue. */
export const NOTIFICATION_TAG = 'plannotator-inbox';
export const DECISION_NOTIFICATION_TAG = 'plannotator-inbox-decisions';

interface NoticeQueue {
  items: readonly { id: string; thread: { id: string }; command_preview?: string }[];
  count: number;
  /** A linked computer did not answer this read in time: its questions may be missing without having ended. */
  behind?: boolean;
}

/**
 * `renotify` is in the Notifications API but not in TypeScript's DOM lib
 * (5.8), so the options type is widened here rather than cast.
 */
export interface InboxNotificationOptions extends NotificationOptions {
  renotify?: boolean;
}

/**
 * The options thread notifications are raised with. One tag keeps one
 * notice at a time; `renotify` makes the replacement alert again. Without it
 * Chrome swaps the content of a notice that still carries the tag (one macOS
 * never displayed, say) with no banner and no sound, so a new question would
 * arrive silently.
 */
export function inboxNotificationOptions(text: { body: string }, options: { silent?: boolean } = {}): InboxNotificationOptions {
  const base: InboxNotificationOptions = { body: text.body, tag: NOTIFICATION_TAG, renotify: true };
  // The Inbox's own sound is on (sound.ts): the system's chime (Windows, Linux) would make it two.
  return options.silent ? { ...base, silent: true } : base;
}

/**
 * One thread's banner (record 6.2): "billing-svc: Claude Code stopped on you",
 * "… is waiting on you" while it asks, "… started a thread" for a new thread
 * that asks nothing; the subject is the body.
 */
export function threadNotificationText(input: {
  project: string;
  agent: string;
  subject: string;
  section: InboxSectionId | null;
  /** The notice is about a question (else a new thread that may ask nothing). Absent: a question. */
  asks?: boolean;
  /** The notice is about a launched session's turn that ended in an error (and no question): "<agent> couldn't answer". */
  failed?: boolean;
}): {
  title: string;
  body: string;
} {
  const asks = input.asks ?? true;
  // Tagged you has no banner words of its own: a person's tag is not an agent's, and only a Spaces server places it.
  const what =
    input.section === 'stopped'
      ? 'stopped on you'
      : asks || input.section === 'holding' || input.section === 'waiting'
        ? 'is waiting on you'
        : input.failed
          ? INBOX_TURN_FAILED_WORDS
          : 'started a thread';
  return { title: `${input.project}: ${input.agent} ${what}`, body: input.subject };
}

/**
 * A burst (record 6.2): "3 waiting in 2 projects", or "2 waiting in
 * billing-svc"; "3 new in …" when a thread in it asks nothing. The body names
 * the projects.
 */
export function burstNotificationText(projects: readonly string[], options: { waiting?: boolean } = {}): { title: string; body: string } {
  const distinct = [...new Set(projects)];
  const where = distinct.length === 1 ? distinct[0]! : plural(distinct.length, 'project');
  const what = options.waiting === false ? 'new' : 'waiting';
  return { title: `${projects.length} ${what} in ${where}`, body: distinct.join(', ') };
}

/** In front, notices this close together are one burst; away, a burst lasts until the tab is back. */
export const FRONT_BURST_MS = 30_000;

/**
 * A message line that is a new thread an agent started: the root's FIRST
 * line (`first` on the event; a look, an archive or an Unarchive rewrites the
 * root and is never first), an agent's, open, and not a thread this page
 * already knew. An Inbox without `first` notifies no new thread. A super thread's event (`super_event`: GitHub's
 * news, written for the person, not an agent asking) is never one, as its phone push is not (core inbox-push.ts).
 */
export function isNewAgentThread(message: InboxMessage, first: boolean | undefined, known: ReadonlySet<string>): boolean {
  return (
    first === true &&
    !message.super_event &&
    message.id === message.thread_id &&
    message.author.kind === 'agent' &&
    message.started_by_person !== true &&
    message.resolved_at === null &&
    (message.person_seen_seq ?? null) === null &&
    (message.person_read_seq ?? null) === null &&
    (message.agent_checked_seq ?? null) === null &&
    !known.has(message.thread_id)
  );
}

/**
 * A message line that is a launched session's failed-turn note (`turn_error`, written by the Inbox alone): its
 * FIRST line only (`first`), so a look or an archive rewriting it, or a catch-up after a restart, never notifies.
 */
export function isFailedTurnNote(message: InboxMessage, first: boolean | undefined): boolean {
  return first === true && message.turn_error === true && message.author.kind === 'agent' && message.resolved_at === null;
}

/** One thread a list read may notify about. */
export interface NotifyItem {
  threadId: string;
  author: InboxAuthor;
  /** A new question in it. */
  asks: boolean;
  command?: string | null;
  /** The thread itself is new. */
  fresh: boolean;
  /** A launched session's turn in it ended in an error (its note, `InboxMessage.turn_error`). */
  failed?: boolean;
  /** What brought it (`thread:<id>`, `<message id>/<question key>`): what tabs claim, so one tab raises each. */
  keys: string[];
}

/**
 * Threads this tab saw snoozed that are back now with a question open: a return
 * follows the rule for a new question (approval "inbox-snooze"), and plain
 * news stays quiet. A thread that came back while no tab was open, or that this
 * tab never saw snoozed, is simply there. One key per return, so one tab
 * raises it.
 */
export function returnedItems(rows: readonly InboxListRow[], wasSnoozed: ReadonlySet<string>): NotifyItem[] {
  return rows.flatMap((row) =>
    row.snooze_back && wasSnoozed.has(row.thread_id) && row.questions.open > 0
      ? [{ threadId: row.thread_id, author: rowWho(row, row.author), asks: true, fresh: false, keys: [`back:${row.thread_id}:${row.snooze_back}`] }]
      : [],
  );
}

/** Several Inbox tabs: each item is raised by the first tab to claim it (`claimNotices`). */
export const NOTICE_CLAIMS_KEY = 'plannotator-inbox-notified';
/** A claim is kept this long: longer than a hidden tab's timers may lag behind the event. */
export const NOTICE_CLAIM_MS = 10 * 60_000;

/**
 * Claim `keys` for this tab: answers the ones no other tab claimed first.
 * The claims live in localStorage (one origin, every tab), read and written
 * under one Web Lock where there is one; without it the check is close
 * enough. Without storage this tab raises everything.
 */
export async function claimNotices(keys: readonly string[], now: number = Date.now()): Promise<string[]> {
  const claim = (): string[] => {
    const claims = readClaims();
    const kept: Record<string, number> = {};
    for (const [key, at] of Object.entries(claims)) if (typeof at === 'number' && now - at < NOTICE_CLAIM_MS) kept[key] = at;
    const mine = keys.filter((key) => !(key in kept));
    for (const key of mine) kept[key] = now;
    try {
      window.localStorage.setItem(NOTICE_CLAIMS_KEY, JSON.stringify(kept));
    } catch {
      // No storage: this tab raises what it has.
    }
    return mine;
  };
  return withClaimsLock(claim);
}

async function withClaimsLock<T>(change: () => T): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (locks?.request) {
    try {
      return await locks.request(NOTICE_CLAIMS_KEY, async () => change());
    } catch {
      // Fall through.
    }
  }
  return change();
}

const readClaims = (): Record<string, number> => {
  try {
    const claims = JSON.parse(window.localStorage.getItem(NOTICE_CLAIMS_KEY) ?? '{}') as Record<string, number> | null;
    return claims && typeof claims === 'object' ? claims : {};
  } catch {
    return {};
  }
};

/** Claimed by an earlier arrival, not by another tab hearing this same one. */
export function claimedBefore(keys: readonly string[], now: number = Date.now()): Set<string> {
  const claims = readClaims();
  return new Set(keys.filter((key) => now - (claims[key] ?? now) >= RING_LOCK_MS && now - claims[key]! < NOTICE_CLAIM_MS));
}

function forgetClaims(keys: readonly string[]): void {
  const old = claimedBefore(keys);
  if (!old.size) return;
  try {
    window.localStorage.setItem(NOTICE_CLAIMS_KEY, JSON.stringify(Object.fromEntries(Object.entries(readClaims()).filter(([key]) => !old.has(key)))));
  } catch {
    return;
  }
}

const outOfReachNow = (threadId: string, behind = false): boolean => {
  const machine = machineOf(threadId);
  if (machine !== null && behind) return true;
  return machine !== null && machineState(machine) !== undefined && machineState(machine) !== 'online';
};

const messageOf = (key: string) => key.slice(0, key.lastIndexOf('/'));

/**
 * Whether a notice starts a new burst: the tab went from away to in front or
 * back since the last one, or, in front, the last one is older than
 * `FRONT_BURST_MS`.
 */
export function startsNewBurst(last: { front: boolean; at: number } | null, front: boolean, now: number): boolean {
  if (!last || last.front !== front) return true;
  return front && now - last.at > FRONT_BURST_MS;
}

export type AskKind = 'ask' | 'moved' | 'blocked';

/**
 * Which line the list shows, if any. It stays on every load until it is
 * resolved (the browser allows this address, or the person says "Not now" /
 * turns notifications off), because a line shown once is easy to miss and a
 * missing permission fails silently:
 * - `moved`: the person allowed notifications at another address of this
 *   computer (the Inbox changed port, or was opened at 127.0.0.1) and this one
 *   has no permission. Shown as soon as the page knows, with the one-click
 *   Allow: they already chose notifications once.
 * - `ask`: the browser has not been asked here. Only once the Inbox holds a
 *   thread (`hasThreads`), never on an empty first run.
 * - `blocked`: the browser blocked this address. A quiet line pointing at
 *   Settings, also only once there is something to notify about.
 */
export function askKind(
  settings: NotificationSettings,
  permission: NotificationPermission,
  origin: string,
  hasThreads = true,
): AskKind | null {
  if (permission === 'granted' || !settings.enabled || settings.dismissed) return null;
  if (permission === 'denied') return hasThreads ? 'blocked' : null;
  if (settings.allowed_origin && settings.allowed_origin !== origin && sameHost(settings.allowed_origin, origin)) return 'moved';
  return hasThreads ? 'ask' : null;
}

/**
 * "Moved" is the Inbox's port changing under the same name. Another name
 * (the tailnet address on another device, or localhost after the tailnet)
 * is another place the Inbox is open, with its own permission: the plain ask.
 * A `.localhost` name (`plannotator.localhost`, the cookie switch, #2184) is
 * this computer, so moving there from localhost is "moved" too.
 */
function sameHost(a: string, b: string): boolean {
  const loopback = (host: string) => host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\./.test(host);
  try {
    const left = new URL(a).hostname;
    const right = new URL(b).hostname;
    return left === right || (loopback(left) && loopback(right));
  } catch {
    return false;
  }
}

function supported(): boolean {
  // The constructor itself, not the name: a Notification property left undefined is no support.
  return typeof window !== 'undefined' && typeof (window as { Notification?: unknown }).Notification === 'function';
}

/**
 * The page's service worker container, or undefined without one. Reading `navigator.serviceWorker` throws where storage
 * is blocked (Firefox), so every read goes through here.
 */
function serviceWorkerContainer(): ServiceWorkerContainer | undefined {
  if (typeof navigator === 'undefined') return undefined;
  try {
    return navigator.serviceWorker ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * This page runs as an installed app (an iPhone home-screen app, Chrome's installed app on Android or the desktop)
 * under the Inbox's service worker: its notices go through the worker (packages/server/inbox-service-worker.ts),
 * whose tap opens their thread. An iPhone has suspended the page by the time the person taps, so a page notice's
 * `onclick` would never run there. A tab and a desktop app that wraps the page keep the page's own notice.
 */
function installedUnderWorker(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  if (!serviceWorkerContainer()?.controller) return false;
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches)
  );
}

/**
 * Show a notice through the page's service worker, whose `notificationclick` handles its tap. False when the page has
 * no active worker or the worker refused.
 */
async function showThroughWorker(title: string, options: InboxNotificationOptions): Promise<boolean> {
  const container = serviceWorkerContainer();
  if (!container) return false;
  try {
    const registration = await container.getRegistration();
    if (!registration?.active) return false;
    await registration.showNotification(title, options);
    return true;
  } catch {
    return false;
  }
}

/** The worker's word that a notice was tapped: the thread it names, or null for the list. Null for any other message. */
function tappedNotice(data: unknown): { thread: string | null } | null {
  if (!data || typeof data !== 'object' || (data as { type?: unknown }).type !== 'open-thread') return null;
  const thread = (data as { thread?: unknown }).thread;
  return { thread: typeof thread === 'string' && thread ? thread : null };
}

function currentPermission(): NotificationPermission | 'unsupported' {
  return supported() ? Notification.permission : 'unsupported';
}

/** This page, for the server's count of open windows (inbox-windows.ts). */
export interface InboxWindowReport {
  id: string;
  permission: NotificationPermission | 'unsupported';
  origin: string;
}

/**
 * The browser put this tab to sleep while it was in the background, so it
 * could not notify: `discarded` (Chrome's Memory Saver closed it and this is
 * the reload) or `frozen` (Chrome froze it for a while). Null otherwise.
 */
export type TabSlept = 'discarded' | 'frozen' | null;

/** A freeze shorter than this is not worth a line (the page catches up as it wakes). */
export const FROZEN_NOTICE_MS = 60_000;

/** A new window id (`crypto.randomUUID`, else random hex). */
function newWindowId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    // Fall through.
  }
  return `w${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
}

/** The test notice's tag: its own, so it never replaces a real notice. */
export const TEST_NOTIFICATION_TAG = 'plannotator-inbox-test';

export type TestResult = 'sent' | 'not-allowed' | 'failed';

/** What a Turn on came to: the browser's answer, or `unavailable` (no Notification, or the ask threw). */
export type TurnOnResult = NotificationPermission | 'unavailable';

/** How long a Turn on waits for the browser before the line says it gave no answer. */
export const TURN_ON_WAIT_MS = 5000;
/** The wait a Turn on uses: `TURN_ON_WAIT_MS` in the product; tests lower `ms` so they need not wait the real 5 s. */
export const turnOnWait = { ms: TURN_ON_WAIT_MS };

export interface InboxNotifications {
  /** The browser's answer for this origin, kept live (site settings, focus). */
  permission: NotificationPermission | 'unsupported';
  /** The line to draw above the list, or null. */
  ask: AskKind | null;
  /**
   * The line to draw on the first-run screen ("No agent has written yet"),
   * or null. The moment before the first question arrives, so it does not
   * wait for a thread as `ask` does; every other rule (dismissed, off,
   * per-origin, moved, blocked) is the same.
   */
  firstRunAsk: AskKind | null;
  /** Whether any open Inbox tab can show a notification (the server's report; null until known). */
  reach: InboxNotifyReach | null;
  setReach: (reach: InboxNotifyReach) => void;
  /** This window as the event stream reports it. */
  windowReport: () => InboxWindowReport;
  /** Tell the server this window's permission now (the event stream's hello calls it: a reconnect's URL may be stale). */
  reportWindow: () => void;
  /** The browser put this tab to sleep in the background (see `TabSlept`). */
  slept: TabSlept;
  dismissSlept: () => void;
  /** Raise a test notice now (Settings): the browser may accept it while the system hides it. */
  sendTest: () => Promise<TestResult>;
  /** Every event-stream line, before the debounced list read. `caughtUp`: the linked computer it came late from. */
  observe: (event: InboxEvent | null, caughtUp?: string | null) => void;
  /** After a list read: raise what the lines brought (and remember the threads it shows). */
  flush: (list: ListModel) => void;
  /** Questions waiting on the person across linked computers. Undefined while off or before its first read. */
  queueChanged: (queue: NoticeQueue | undefined) => void;
  /**
   * Ask the browser; settles with its answer, or `default` after `TURN_ON_WAIT_MS` with none. `onAnswer` runs on the
   * browser's answer whenever it comes, in time or after the wait.
   */
  turnOn: (onAnswer?: (answer: NotificationPermission) => void) => Promise<TurnOnResult>;
  notNow: () => void;
  /** On asks the browser the way `turnOn` does and settles with what came of it; off settles with nothing. */
  setEnabled: (next: boolean) => Promise<TurnOnResult | void>;
}

let asking = 0;
/** The browser's prompt from Turn on is out: no one-time dialog opens over it. */
export const askingBrowser = (): boolean => asking > 0;

/**
 * Ask the browser for notifications. Settles with its answer once `onAnswer` has run, `unavailable` when the
 * ask throws or fails, or `default` after `TURN_ON_WAIT_MS` with none: a quiet prompt (Edge's default, Chrome's
 * quiet chip) waits in the address bar with no answer, maybe forever. A later answer still runs `onAnswer`.
 */
function askBrowser(onAnswer: (answer: NotificationPermission) => Promise<void>): Promise<TurnOnResult> {
  asking++;
  // The answer comes through the promise, or through the callback: an old Safari takes only the callback and returns
  // nothing, so nothing is known until it calls back (still within the wait below). The first answer counts; a
  // request that throws rejects, which is `unavailable`.
  const asked = new Promise<NotificationPermission>((resolve, reject) => {
    const returned: Promise<NotificationPermission> | undefined = Notification.requestPermission(resolve);
    if (returned) Promise.resolve(returned).then(resolve, reject);
  });
  const answered = asked.then(
    async (answer): Promise<TurnOnResult> => {
      await onAnswer(answer);
      return answer;
    },
    (): TurnOnResult => 'unavailable',
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<TurnOnResult>((settle) => {
    timer = setTimeout(() => settle('default'), turnOnWait.ms);
  });
  return Promise.race([answered, waited]).finally(() => {
    clearTimeout(timer);
    asking--;
  });
}

export function useInboxNotifications(options: {
  settings: NotificationSettings | null;
  onSettings: (next: NotificationSettings) => void;
  /** `questionId`: the question it notified about (`<message id>/<key>`), absent for a new thread. */
  openThread: (threadId: string, questionId?: string) => void;
  openList: () => void;
  /**
   * New agent news arrived (before any notification rule): `asks`, a new question among it (or a snoozed thread back
   * with one); `plain`, an agent message that asks nothing. The sound decides for itself, by the person's choice
   * (sound.ts, soundRing.ts), and answers which of it the bell really rang for: a notice about that news is silent, so
   * there is one sound on every OS. Every other notice keeps the system's. A question the person sees is left out.
   */
  onAgentNews?: (news: RingNews) => RangFor;
  /** Another Inbox tab is in front: it raises what arrives, so this one does not. */
  otherTabInFront?: () => boolean;
  /** The thread is open and visible (its pane mounted and not covered): a failed turn in it raises nothing while in front. */
  threadOnScreen?: (threadId: string) => boolean;
  personSees?: (threadId: string, messageId: string) => boolean;
  /** A launched session's turn failed (once per failed turn): it may have hit a limit, so the accounts read again. */
  onFailedTurn?: () => void;
}): InboxNotifications {
  const [permission, setPermission] = useState(currentPermission);
  /** The Inbox holds a thread (a list read showed one): the plain ask and the blocked line wait for it. */
  const [hasThreads, setHasThreads] = useState(false);
  const [reach, setReach] = useState<InboxNotifyReach | null>(null);
  const [slept, setSlept] = useState<TabSlept>(() =>
    typeof document !== 'undefined' && (document as Document & { wasDiscarded?: boolean }).wasDiscarded === true ? 'discarded' : null,
  );
  const windowId = useRef<string>('');
  if (!windowId.current) setThisWindowId((windowId.current = newWindowId()));
  const permissionRef = useRef(permission);
  permissionRef.current = permission;
  const settingsRef = useRef(options.settings);
  settingsRef.current = options.settings;
  const openRef = useRef({ thread: options.openThread, list: options.openList });
  openRef.current = { thread: options.openThread, list: options.openList };
  const onSettingsRef = useRef(options.onSettings);
  onSettingsRef.current = options.onSettings;
  const soundRef = useRef({ news: options.onAgentNews });
  soundRef.current = { news: options.onAgentNews };
  const tabsRef = useRef({ onScreen: options.threadOnScreen, sees: options.personSees, otherInFront: options.otherTabInFront });
  tabsRef.current = { onScreen: options.threadOnScreen, sees: options.personSees, otherInFront: options.otherTabInFront };
  const onFailedTurnRef = useRef(options.onFailedTurn);
  onFailedTurnRef.current = options.onFailedTurn;
  const messages = useRef(new Map<string, { threadId: string; author: InboxAuthor; command?: string | null }>());
  const counted = useRef(new Set<string>());
  /** Every thread a list read showed this page: a later line of one of those roots is never a new thread. */
  const known = useRef(new Set<string>());
  /** The threads snoozed at the last list read: only their return can ring. */
  const snoozedSeen = useRef<ReadonlySet<string>>(new Set());
  /** New questions (message id and claim key), waiting for the list read. */
  const pending = useRef<{ messageId: string; key: string }[]>([]);
  /** New threads an agent started, waiting for the list read. */
  const pendingThreads = useRef<string[]>([]);
  /** The threads of new agent messages (each message's first line), waiting for the list read: the sound's news. */
  const pendingNews = useRef<string[]>([]);
  /** New failed-turn notes (message id and claim key), waiting for the list read. */
  const pendingFailed = useRef<{ messageId: string; key: string }[]>([]);
  const away = useRef<ReturnType<typeof createAwayQuestions> | undefined>(undefined);
  away.current ??= createAwayQuestions();
  const awayTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastList = useRef<ListModel | null>(null);
  useEffect(() => () => clearTimeout(awayTimer.current), []);
  /** The last list read that came before the settings: flushed once they are read. */
  const waitingList = useRef<ListModel | null>(null);
  /** The threads of the current burst, with their project names and whether they ask. */
  const burst = useRef(new Map<string, { project: string; asks: boolean }>());
  /** When the last notice was raised, and whether the tab was in front then. */
  const lastNotice = useRef<{ front: boolean; at: number } | null>(null);

  // The queue can change without a new message, e.g. the coordinator passes a question up.
  // A read on load is a baseline. Later arrivals alert once, then silently replace the count
  // on the same tag. An answer on another computer also updates (or closes) the notice.
  const previewId = useRef<string | null>(null);
  const queue = useRef<NoticeQueue | undefined>(undefined);
  const leftQueue = useRef(new Set<string>());
  const outOfReach = useRef(new Map<string, string>());
  const queueNotice = useRef<Notification | null>(null);
  const noticeThread = useRef<string | null>(null);
  const queueBurst = useRef<{ front: boolean; at: number } | null>(null);
  const closeQueueNotice = useCallback(() => {
    queueNotice.current?.close();
    queueNotice.current = null;
  }, []);
  useEffect(() => {
    if (!options.settings?.enabled || permission !== 'granted') closeQueueNotice();
  }, [options.settings?.enabled, permission, closeQueueNotice]);
  useEffect(() => () => {
    queue.current = undefined;
    closeQueueNotice();
  }, [closeQueueNotice]);

  const queueChanged = useCallback((next: NoticeQueue | undefined) => {
    const before = queue.current;
    queue.current = next;
    const waiting = new Set(next?.items.map((d) => d.id));
    if (next && next !== before) {
      for (const d of before?.items ?? []) if (!waiting.has(d.id)) outOfReach.current.set(d.id, d.thread.id);
      const ended = [...outOfReach.current].filter(([id, thread]) => !waiting.has(id) && !outOfReachNow(thread, next.behind)).map(([id]) => id);
      for (const id of ended) {
        outOfReach.current.delete(id);
        leftQueue.current.add(id);
      }
      if (ended.length) void withClaimsLock(() => forgetClaims(ended));
    }
    if (!next?.count) return closeQueueNotice();
    if (!before || before.items === next.items) return;
    const seen = new Set(before.items.map((d) => d.id));
    const back = next.items.filter((d) => !seen.has(d.id));
    const known = claimedBefore(back.map((d) => d.id));
    const added = back.filter((d) => !outOfReach.current.has(d.id) && !known.has(d.id));
    for (const { id } of back) outOfReach.current.delete(id);
    const front = pageInFront();
    const unseen = added.filter((d) => !front || !((leftQueue.current.has(d.id) && broughtBack(d.thread.id, messageOf(d.id), d.id)) || tabsRef.current.sees?.(d.thread.id, messageOf(d.id))));
    const rang = unseen.length > 0 && soundRef.current.news?.({ asks: true, plain: false })?.asks;
    const canRaise = () => settingsRef.current?.enabled && currentPermission() === 'granted';
    if (!canRaise()) return;
    const show = (alert: boolean, claimed?: readonly string[]) => {
      const current = queue.current;
      if (!current?.count || !canRaise()) return;
      // A silent count update keeps the question that raised the notice, unless it was answered.
      const noticeFor = () => {
        const items = queue.current?.items;
        return items?.find(item => item.thread.id === noticeThread.current)?.thread.id ?? items?.[0]?.thread.id;
      };
      const title = `${formatCount(current.count)} waiting on you`;
      const options: InboxNotificationOptions = {
        tag: DECISION_NOTIFICATION_TAG,
        body: 'Open the thread in Plannotator Inbox.',
        silent: !alert || !!rang,
        renotify: alert,
        // Through the worker, a tap opens this thread as a thread notice's does; the same tag replaces it there too.
        data: { thread: noticeFor() ?? null },
      };
      // Never substitute a different command when another decision moves up the queue.
      if (claimed) {
        const ids = new Set(claimed);
        previewId.current = current.items.find(item => ids.has(item.id))?.id ?? null;
      }
      const preview = current.items.find(item => item.id === previewId.current)?.command_preview;
      if (preview) options.body = preview;
      if (installedUnderWorker()) {
        void showThroughWorker(title, options);
        return;
      }
      try {
        const notice = new Notification(title, options);
        queueNotice.current = notice;
        notice.onclose = () => {
          if (queueNotice.current === notice) queueNotice.current = null;
        };
        notice.onclick = () => {
          window.focus();
          closeQueueNotice();
          gestured();
          const thread = noticeFor();
          if (thread && !openInOwnTab(thread)) openRef.current.thread(thread);
          signalNotificationClick();
        };
      } catch {
        // A browser that only notifies through a service worker (Chrome on Android): through it.
        void showThroughWorker(title, options);
      }
    };
    // Only the tab holding a live banner can update it. Never resurrect a dismissed
    // one when an answer arrives, or take a new question from the tab in front.
    const keys = unseen.map((d) => d.id);
    if (!keys.length || (!front && tabsRef.current.otherInFront?.())) {
      // With an Inbox tab in front, that tab alone tells what is new; an answer closes the notice instead of raising a smaller count.
      if (front || tabsRef.current.otherInFront?.()) {
        if (next.count < before.count) closeQueueNotice();
        return;
      }
      if (queueNotice.current && before.count !== next.count) show(false);
      return;
    }
    void claimNotices(keys).then((claimed) => {
      if (!claimed.length || !queue.current) return;
      const ids = new Set(claimed);
      const question = queue.current.items.find(item => ids.has(item.id));
      if (!question) return;
      noticeThread.current = question.thread.id;
      const at = Date.now();
      show(!queueNotice.current || startsNewBurst(queueBurst.current, front, at), claimed);
      queueBurst.current = { at, front };
    });
  }, [closeQueueNotice]);

  // A grant or block made in the browser's site settings shows without a
  // reload: the permission's `change` event where there is one, and a fresh
  // read whenever the tab comes back (a browser without the event, or one
  // that fires it late).
  useEffect(() => {
    if (!supported()) return;
    let status: PermissionStatus | null = null;
    let gone = false;
    const sync = () => setPermission(currentPermission());
    navigator.permissions
      ?.query?.({ name: 'notifications' })
      .then((s) => {
        if (gone) return;
        status = s;
        s.addEventListener('change', sync);
      })
      .catch(() => {});
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      gone = true;
      status?.removeEventListener('change', sync);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  // Tell the server what this window may do, whenever it changes and every
  // time the event stream (re)connects (`reportWindow`, called on the
  // stream's hello), so "Notifications reach you" is true across tabs, past
  // a long disconnect and across an Inbox restart (inbox-windows.ts). An
  // older Inbox answers 404: nothing to tell.
  // `used`: this window has focus, so `plannotator inbox --open <thread>` moves this one (inbox-windows.ts `showTarget`).
  const reportWindow = useCallback(() => {
    void inboxApi
      // A tab listening to another tab's stream names it, so the server counts this tab under it (sharedEvents.ts).
      // `thread_tab`: the thread this tab shows alone (threadTab.ts), so `--open` never moves it to another thread.
      .reportWindow({ window: windowId.current, permission: permissionRef.current, origin: window.location.origin, served_by: inboxEventsServedBy(), used: document.hasFocus(), thread_tab: threadTabNow(), ...tellListAsked(), at: windowStamp() })
      .then((answer) => setReach(answer.notify_reach))
      .catch(() => {});
  }, []);
  useEffect(() => {
    reportWindow();
  }, [permission, reportWindow]);
  // The person went back to the full Inbox in a thread's own tab: it is an Inbox tab now.
  useEffect(() => onThreadTabChange(reportWindow), [reportWindow]);
  // The window shows another list: the stream carries that one from now on.
  useEffect(() => onListAsked(reportWindow), [reportWindow]);
  // The window the person comes back to is the one they use: report it, so it is the one a thread is shown in.
  useEffect(() => {
    window.addEventListener('focus', reportWindow);
    return () => window.removeEventListener('focus', reportWindow);
  }, [reportWindow]);

  // Chrome may freeze a background tab (Energy Saver) and discard one
  // (Memory Saver). A frozen tab runs nothing, so a notice can only come late,
  // as it wakes and the event stream catches up; a discarded tab is gone until
  // the person comes back and it reloads. Either way the page says so once.
  useEffect(() => {
    let frozenAt: number | null = null;
    const freeze = () => {
      frozenAt = Date.now();
    };
    const resume = () => {
      if (frozenAt !== null && Date.now() - frozenAt >= FROZEN_NOTICE_MS) setSlept((current) => current ?? 'frozen');
      frozenAt = null;
    };
    document.addEventListener('freeze', freeze);
    document.addEventListener('resume', resume);
    return () => {
      document.removeEventListener('freeze', freeze);
      document.removeEventListener('resume', resume);
    };
  }, []);

  // Back in front: close the queue notice. The next notice starts a new burst.
  useEffect(() => {
    const back = () => {
      if (pageInFront()) {
        burst.current.clear();
        queueBurst.current = null;
        closeQueueNotice();
      }
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [closeQueueNotice]);

  const save = useCallback(async (change: Partial<NotificationSettings>) => {
    const current = settingsRef.current;
    if (current) onSettingsRef.current({ ...current, ...change });
    try {
      onSettingsRef.current((await inboxApi.saveNotifications(change)).notifications);
    } catch {
      if (current) onSettingsRef.current(current);
    }
  }, []);

  const flushRef = useRef<(list: ListModel) => void>(() => {});
  const takeAway = useCallback((list: ListModel): boolean => {
    const late = away.current!.take(list, (id) => messages.current.get(id)?.threadId).filter(({ key }) => !counted.current.has(key));
    for (const { key } of late) counted.current.add(key);
    pending.current.push(...late);
    return late.length > 0;
  }, []);
  const observe = useCallback((event: InboxEvent | null, caughtUp: string | null = null) => {
    if (!event) return;
    if (caughtUp) {
      away.current!.hear(caughtUp, event);
      clearTimeout(awayTimer.current);
      awayTimer.current = setTimeout(() => {
        if (lastList.current && takeAway(lastList.current)) flushRef.current(lastList.current);
      }, AWAY_QUIET_MS + 50);
    }
    if (event.kind === 'message' && event.message.author.kind === 'agent') {
      const message = event.message;
      const command = !queue.current && isInboxPermissionSession(event.message.author.session)
        ? inboxPermissionCommandLine(message.body, parseInboxQuestionBlocks(message.body)[0]?.prompt ?? '') : null;
      messages.current.set(message.id, { threadId: message.thread_id, author: message.author, command });
      if (caughtUp) return;
      // Any new agent message, by its first line (a look, an archive or a catch-up's later line is not news), for the
      // sound. An agent's routine change line and the Inbox's own launch notes (a dialog answered Cancel, a session
      // file gone) are notes of what happened, not words to the person: never news. A failed turn's note is (it notifies).
      // A super thread's event (`super_event`) is a source's news, not an agent's: no sound either.
      const news = `news:${message.id}`;
      const note = !!message.scheduled_change || !!message.super_event || (message.launch_note === true && message.turn_error !== true);
      if (event.first === true && !note && !counted.current.has(news)) {
        counted.current.add(news);
        pendingNews.current.push(message.thread_id);
      }
      const id = `thread:${message.thread_id}`;
      if (!counted.current.has(id) && isNewAgentThread(message, event.first, known.current)) {
        counted.current.add(id);
        pendingThreads.current.push(message.thread_id);
      }
      // A launched session's failed turn: its note's first line, once (the note is written once per failed turn).
      const failed = `failed:${message.id}`;
      if (isFailedTurnNote(message, event.first) && !counted.current.has(failed)) {
        counted.current.add(failed);
        pendingFailed.current.push({ messageId: message.id, key: failed });
        onFailedTurnRef.current?.();
      }
    } else if (event.kind === 'question' && !caughtUp) {
      const q = event.question;
      const id = `${q.message_id}/${q.key}`;
      // A new question is open at revision 0; a pick or a Send of an old one is not an item. What
      // waits is the list's own rule (core inboxQuestionWaitsForList), so a notice, the list and the
      // Decide count agree: an orphaned record never notifies.
      if (!inboxQuestionWaitsForList(q) || q.state !== 'open' || q.revision !== 0 || counted.current.has(id)) return;
      counted.current.add(id);
      pending.current.push({ messageId: q.message_id, key: id });
    }
  }, []);

  /** The person tapped or clicked a notice: the burst is seen, and `open` opens what it named. */
  const followed = useCallback((open: () => void) => {
    burst.current.clear();
    lastNotice.current = null;
    // The person's click: the thread it opens is one they chose ("Recent activity", recentActs.ts).
    gestured();
    open();
    signalNotificationClick();
  }, []);

  /** Raise one notice for `items` (this tab claimed them), folding them into the burst. */
  const raise = useCallback((items: NotifyItem[], rows: Map<string, InboxListRow>, front: boolean, rang: RangFor) => {
    const at = Date.now();
    if (startsNewBurst(lastNotice.current, front, at)) burst.current.clear();
    lastNotice.current = { front, at };
    // A thread the person has open on screen has been seen: it leaves the burst.
    if (front) {
      for (const threadId of [...burst.current.keys()]) if (tabsRef.current.onScreen?.(threadId) === true) burst.current.delete(threadId);
    }
    for (const item of items) {
      const earlier = burst.current.get(item.threadId);
      burst.current.delete(item.threadId);
      burst.current.set(item.threadId, {
        project: rows.get(item.threadId)?.project.name ?? 'Plannotator Inbox',
        asks: item.asks || (earlier?.asks ?? false),
      });
    }
    let text: { title: string; body: string };
    let open: () => void;
    /** The thread a tap opens (the burst's one thread), else null (the list): a notice through the worker carries it. */
    let thread: string | null = null;
    if (burst.current.size <= 1) {
      const item = items.at(-1)!;
      const row = rows.get(item.threadId);
      text = threadNotificationText({
        project: row?.project.name ?? 'Plannotator Inbox',
        agent: authorName(item.author),
        subject: (!item.failed ? item.command : null) ?? row?.subject ?? '(no subject)',
        section: row?.section ?? null,
        asks: burst.current.get(item.threadId)?.asks ?? item.asks,
        failed: item.failed === true,
      });
      // The question it notified about (`<message id>/<key>`). Unused since decision mode went thread only (2026-10-27).
      const question = item.keys.filter((key) => !key.startsWith('thread:')).at(-1);
      // A thread open in its own tab shows there (threadTab.ts); else here, as a row's click.
      open = () => void (openInOwnTab(item.threadId) || openRef.current.thread(item.threadId, question));
      thread = item.threadId;
    } else {
      const entries = [...burst.current.values()];
      text = burstNotificationText(
        entries.map((entry) => entry.project),
        { waiting: entries.every((entry) => entry.asks) },
      );
      open = () => openRef.current.list();
    }
    // Silent only when the bell really rang for this news: never for news it stayed quiet for.
    const silent = items.some((item) => (item.asks ? rang.asks : item.fresh ? rang.fresh : rang.plain));
    const notice: InboxNotificationOptions = { ...inboxNotificationOptions(text, { silent }), data: { thread } };
    // An installed app: through the worker, whose tap opens the thread (the worker's message, below).
    if (installedUnderWorker()) {
      void showThroughWorker(text.title, notice);
      return;
    }
    try {
      const notification = new Notification(text.title, notice);
      notification.onclick = () => {
        window.focus();
        notification.close();
        followed(open);
      };
    } catch {
      // A browser that only notifies through a service worker (Chrome on Android): through it.
      void showThroughWorker(text.title, notice);
    }
  }, [followed]);

  // A notice shown through the worker was tapped (inbox-service-worker.ts): the worker brought this window forward and
  // names the thread (null: a burst's, the list). As a click on a page notice.
  useEffect(() => {
    const container = serviceWorkerContainer();
    if (!container) return;
    const tapped = (event: MessageEvent) => {
      const notice = tappedNotice(event.data);
      if (!notice) return;
      const { thread } = notice;
      followed(thread ? () => void (openInOwnTab(thread) || openRef.current.thread(thread)) : () => openRef.current.list());
    };
    container.addEventListener('message', tapped);
    // The worker's messages wait until the page says it listens (or until the page has loaded).
    container.startMessages?.();
    return () => container.removeEventListener('message', tapped);
  }, [followed]);

  const flush = useCallback(
    (list: ListModel) => {
      lastList.current = list;
      const rowList = list.sections.flatMap((section) => section.threads);
      // Snoozed threads (approval "inbox-snooze") are in no section. They are known threads all the same, and
      // nothing notifies for them; what they asked rings when they come back, by the rule below.
      const snoozed = new Set((list.snoozed ?? []).map((row) => row.thread_id));
      for (const row of rowList) known.current.add(row.thread_id);
      for (const threadId of snoozed) known.current.add(threadId);
      if (rowList.length > 0 || snoozed.size > 0 || (list.projects ?? []).some((project) => project.threads > 0)) setHasThreads(true);
      // Until the settings are read nobody knows whether to notify or ring: what is new waits for them (the effect below).
      if (!settingsRef.current) {
        waitingList.current = list;
        return;
      }
      waitingList.current = null;
      takeAway(list);
      const questions = pending.current;
      const fresh = pendingThreads.current;
      const failures = pendingFailed.current;
      const news = pendingNews.current;
      pending.current = [];
      pendingThreads.current = [];
      pendingFailed.current = [];
      pendingNews.current = [];
      const back = returnedItems(rowList, snoozedSeen.current);
      snoozedSeen.current = snoozed;
      // Nothing an agent writes rings a snoozed thread, nor one that is still in the Done list after it.
      const quiet = new Set([...snoozed, ...rowList.filter(inboxRowInDone).map((row) => row.thread_id)]);
      const heard = news.some((threadId) => !quiet.has(threadId));
      if (questions.length === 0 && fresh.length === 0 && back.length === 0 && failures.length === 0 && !heard) return;
      // The threads these items landed in, newest last, with the agent that wrote.
      const threads = new Map<string, NotifyItem>();
      for (const item of back) threads.set(item.threadId, item);
      for (const threadId of fresh) {
        if (quiet.has(threadId)) continue;
        const root = messages.current.get(threadId);
        if (root) threads.set(threadId, { threadId, author: root.author, asks: false, fresh: true, keys: [`thread:${threadId}`] });
      }
      // A failed turn notifies as a question does (never while its thread is open and visible, nothing while snoozed), in its own words.
      for (const { messageId, key } of failures) {
        const message = messages.current.get(messageId);
        if (!message || quiet.has(message.threadId)) continue;
        const before = threads.get(message.threadId);
        threads.delete(message.threadId);
        threads.set(message.threadId, {
          threadId: message.threadId,
          author: message.author,
          asks: before?.asks ?? false,
          fresh: before?.fresh ?? false,
          failed: true,
          keys: [...(before?.keys ?? []), key],
        });
      }
      for (const { messageId, key } of questions) {
        const message = messages.current.get(messageId);
        if (!message || quiet.has(message.threadId)) continue;
        const before = threads.get(message.threadId);
        threads.delete(message.threadId);
        threads.set(message.threadId, {
          threadId: message.threadId,
          author: message.author,
          command: message.command,
          asks: true,
          fresh: before?.fresh ?? false,
          ...(before?.failed ? { failed: true } : {}),
          keys: [...(before?.keys ?? []), key],
        });
      }
      const front = pageInFront();
      const asked = new Set(questions.map((q) => q.key));
      const seen = new Set<NotifyItem>();
      if (front) {
        for (const item of threads.values()) {
          const keys = item.keys.filter((key) => asked.has(key));
          if (keys.length > 0 && keys.every((key) => tabsRef.current.sees?.(item.threadId, messageOf(key)) === true)) seen.add(item);
        }
      }
      const found = [...threads.values()];
      // Once the queue is available it alone decides which questions are the person's.
      // Keep the raw questions in `threads` to avoid ringing for them as plain replies.
      const alerts = queue.current ? found.filter((item) => !item.asks || item.failed) : found;
      const asks = !queue.current && found.some((item) => item.asks && !seen.has(item));
      // Plain news: an agent message in a thread that asks nothing here (a reply or a failed turn's note).
      const newThread = found.some((item) => item.fresh && !item.asks);
      const plain = found.some((item) => !item.asks && !item.fresh) || news.some((threadId) => !quiet.has(threadId) && threads.get(threadId)?.asks !== true && threads.get(threadId)?.fresh !== true);
      // The sound does not depend on notifications (off, not allowed or blocked, it still rings); it hears every
      // agent message and rings by the person's choice. A plain reply raises no notice, so it ends here.
      const rang = asks || plain || newThread ? (soundRef.current.news?.({ asks, plain, fresh: newThread }) ?? RANG_FOR_NOTHING) : RANG_FOR_NOTHING;
      if (alerts.length === 0) return;
      const settings = settingsRef.current;
      if (!settings || !settings.enabled || !supported()) return;
      const now = Notification.permission;
      setPermission(now);
      // No permission here: nothing is raised, and this tab claims nothing, so a
      // tab that may not notify (an old address, a blocked one) never takes an
      // item another tab would have shown (claimNotices). The line above the
      // list says what to do (askKind).
      if (now !== 'granted') return;
      // Another Inbox tab in front raises it (and knows what it has on screen).
      if (!front && tabsRef.current.otherInFront?.() === true) return;
      const items = alerts.filter((item) => item.fresh || !(item.asks ? seen.has(item) : front && tabsRef.current.onScreen?.(item.threadId) === true));
      if (items.length === 0) return;
      const rows = new Map(rowList.map((row) => [row.thread_id, row]));
      // Several tabs: each item goes to the first tab that claims it.
      void claimNotices(items.flatMap((item) => item.keys)).then((claimed) => {
        const mine = new Set(claimed);
        const raised = items.filter((item) => item.keys.some((key) => mine.has(key)));
        if (raised.length > 0) raise(raised, rows, front, rang);
      });
    },
    [raise],
  );
  flushRef.current = flush;
  const settingsRead = options.settings !== null;
  useEffect(() => {
    if (settingsRead && waitingList.current) flush(waitingList.current);
  }, [settingsRead, flush]);

  /** Blocked by this page's Turn on: the line says so until Hide, though the block is saved as an answer. */
  const [blockedNow, setBlockedNow] = useState(false);

  const turnOn = useCallback(async (onAnswer?: (answer: NotificationPermission) => void): Promise<TurnOnResult> => {
    if (!supported()) return 'unavailable';
    return askBrowser(async (answer) => {
      setPermission(answer);
      // Allow: on, here. Block in the browser's prompt is an answer too (no line
      // nags about it on a later load). Closing the prompt answers nothing: the line stays.
      if (answer === 'granted') await save({ enabled: true, dismissed: false, allowed_origin: window.location.origin });
      else if (answer === 'denied') {
        setBlockedNow(true);
        await save({ dismissed: true });
      }
      onAnswer?.(answer);
    });
  }, [save]);

  const notNow = useCallback(() => {
    setBlockedNow(false);
    void save({ dismissed: true });
  }, [save]);

  // Allowed here (the prompt, or the browser's site settings while the page
  // is open): this address is where notifications work now, so a later move
  // to another port is told as "moved". Once per page, so two tabs at two
  // allowed addresses do not write back and forth.
  const recordedOrigin = useRef(false);
  useEffect(() => {
    const settings = options.settings;
    if (recordedOrigin.current || permission !== 'granted' || !settings?.enabled) return;
    if (settings.allowed_origin === window.location.origin) return;
    recordedOrigin.current = true;
    void save({ allowed_origin: window.location.origin });
  }, [permission, options.settings, save]);

  const sendTest = useCallback(async (): Promise<TestResult> => {
    if (!supported() || Notification.permission !== 'granted') {
      setPermission(currentPermission());
      return 'not-allowed';
    }
    const title = 'Plannotator Inbox: test notification';
    const notice: InboxNotificationOptions = {
      ...inboxNotificationOptions({ body: `Notifications from ${window.location.host} reach you.` }),
      tag: TEST_NOTIFICATION_TAG,
    };
    // No `data.thread`: its tap only brings the window forward.
    if (installedUnderWorker()) return (await showThroughWorker(title, notice)) ? 'sent' : 'failed';
    try {
      const notification = new Notification(title, notice);
      notification.onclick = () => {
        window.focus();
        notification.close();
        signalNotificationClick();
      };
      return 'sent';
    } catch {
      // Chrome on Android: only through the service worker.
      return (await showThroughWorker(title, notice)) ? 'sent' : 'failed';
    }
  }, []);

  const windowReport = useCallback((): InboxWindowReport => ({ id: windowId.current, permission: permissionRef.current, origin: window.location.origin }), []);
  const dismissSlept = useCallback(() => setSlept(null), []);

  const setEnabled = useCallback(
    async (next: boolean): Promise<TurnOnResult | void> => {
      if (!next) return save({ enabled: false });
      if (!supported()) return 'unavailable';
      const onAnswer = async (answer: NotificationPermission) => {
        setPermission(answer);
        // Turning them on here is an answer too: an earlier "Not now" no longer stands.
        if (answer === 'granted') await save({ enabled: true, dismissed: false, allowed_origin: window.location.origin });
      };
      const known = Notification.permission;
      if (known !== 'default') return onAnswer(known).then(() => known);
      // Not asked yet: the same ask as Turn on, so a prompt closed or never shown is said, not silent.
      return askBrowser(onAnswer);
    },
    [save],
  );

  // A block this page's Turn on got stays said on this page (the blocked line, with How to allow), not a line that vanishes.
  const lineSettings = options.settings && blockedNow ? { ...options.settings, dismissed: false } : options.settings;
  const ask = lineSettings && permission !== 'unsupported' ? askKind(lineSettings, permission, window.location.origin, hasThreads) : null;
  const firstRunAsk = lineSettings && permission !== 'unsupported' ? askKind(lineSettings, permission, window.location.origin, true) : null;

  return { permission, ask, firstRunAsk, reach, setReach, windowReport, reportWindow, slept, dismissSlept, sendTest, observe, flush, queueChanged, turnOn, notNow, setEnabled };
}
