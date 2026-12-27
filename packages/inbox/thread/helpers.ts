/** The thread pane's plain helpers: its constants, the fold's state, the words of its moments, and who a Send reaches. */
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import type { InboxMessageWire, InboxQuestion, InboxThread, InboxUpload } from '@plannotator/core/inbox-types';
import { capQuestionPrompt, emptyQuestionAnswer, indexQuestionBlocks, type QuestionAnswer } from '@plannotator/core/question-block';
import { inboxAskingMessage, type InboxAnnotationRecord, type InboxQuestionState, isAgentAuthor, isPersonAuthor } from '@plannotator/core/inbox-types';
import { InboxApiError, type OutboxView } from '../api';
import { annotationOf } from '../attachments';
import { shownFeed } from '../coordinator/floatingFoot';
import { agentName, clockTime, dateTime, dayWords } from '../format';
import { PILL_BAND_PX, atEnd } from '../seenOnSight';
import type { AskingSession } from '../components/ReplyRoute';
import type { ReviewOutcome } from '../components/ReviewCard';
import type { SentAnswerGroup } from '../sentReply';
import { answersItself, routeSendAnnotations, sendTargetsOf } from '../sendTargets';
/** A script's post in the thread: its name and how it is told apart (Thread.tsx imports them here). */
export { isScriptPost, messageAuthorName, SCRIPT_AUTHOR_NAME, threadAskerName } from '../scriptAuthor';

export const noop = () => {};
export const NO_ANNOTATIONS: never[] = [];
export const NO_IDS: ReadonlySet<string> = new Set();
/** The reply box starts with no files: they come only from a paste (compose's tiles and upload path). */
export const NO_UPLOADS: InboxUpload[] = [];
export const NO_OUTBOX: readonly OutboxView[] = [];

/** The fold state of one open thread: in memory only, decided once when the thread opens. */
export interface FoldState {
  omitted?: number;
  threadId: string;
  /** Messages shown as one line. A message that arrives later is not in it, so it shows open. */
  folded: Set<string>;
  /** The middle of each long read run ("N earlier messages"), by run. */
  hidden: string[][];
  /**
   * How many of each run's messages show, counted from its newest end: a step of "Show 20 earlier" adds
   * FOLD_STEP, "Show all" the rest (approval "inbox-thread-fold-steps").
   */
  shown: number[];
  /** The messages the last step brought in: they fade in once (`data-fold-new`). */
  stepped: ReadonlySet<string>;
}

/** Messages one step of the middle fold brings in, just above the newer ones (approval "inbox-thread-fold-steps"). */
export const FOLD_STEP = 20;
/** The part of a run still behind its fold: its oldest messages, all but the `shown` newest. */
export const stillHidden = (ids: readonly string[], shown = 0): readonly string[] => (shown >= ids.length ? [] : ids.slice(0, ids.length - shown));

export function inView(body: HTMLElement | null, article: HTMLElement | null): boolean {
  if (!body || !article) return false;
  const view = body.getBoundingClientRect();
  const at = article.getBoundingClientRect();
  return at.bottom > view.top && at.top < view.bottom;
}

/** The first message whose top is in the thread's view (`body`): what is above it may grow, it stays put. */
export function topVisibleMessage(body: HTMLElement | null): string | null {
  if (!body) return null;
  const top = body.getBoundingClientRect().top;
  const articles = [...body.querySelectorAll<HTMLElement>('[data-message-article]')];
  const found = articles.find((a) => a.getBoundingClientRect().top >= top - 1) ?? articles[articles.length - 1];
  return found?.getAttribute('data-message-article') ?? null;
}

/**
 * Shift+J / Shift+K (Thread.tsx): focus the next or previous message head (or the middle fold) in the thread's view
 * (`body`), from the one holding focus, else from the first whose top is in view. `draw` draws a put-away message first
 * (putAway.ts).
 */
export function moveMessageFocus(body: HTMLElement | null, step: 1 | -1, draw: (messageId: string) => void): void {
  if (!body) return;
  const heads = [...body.querySelectorAll<HTMLElement>('[data-fold-head], [data-put-away]')];
  if (heads.length === 0) return;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const home = active?.closest('[data-message-article], [data-middle-fold]') ?? null;
  let index = body.contains(active) ? heads.findIndex((h) => h === active || (home !== null && h.closest('[data-message-article], [data-middle-fold]') === home)) : -1;
  if (index < 0) {
    const top = body.getBoundingClientRect().top;
    index = heads.findIndex((h) => h.getBoundingClientRect().top >= top) - (step === 1 ? 1 : 0);
  }
  const at = heads[Math.max(0, Math.min(heads.length - 1, index + step))];
  const away = at?.matches('[data-put-away]') ? at.closest<HTMLElement>('[data-message-article]') : null;
  if (away) draw(away.dataset.messageArticle!);
  const next = away ? away.querySelector<HTMLElement>('[data-fold-head]') : at;
  if (next) {
    next.focus({ preventScroll: true });
    next.scrollIntoView?.({ block: 'nearest' });
  }
}

/**
 * "Today, 9:12 AM" or "Oct 3, 9:12 AM": a moment in the thread's meta line. A dated day goes through `dateTime`, so
 * the locale joins its day and time its own way ("12月1日 11:03", never "12月1日, 11:03"); English reads as before.
 * `now` and `locale`: tests pin them; absent, the clock and the runtime's locale.
 */
export function momentWords(iso: string, now: Date = new Date(), locale?: string): string {
  const day = dayWords(iso, now, locale);
  if (!day) return '';
  if (day !== 'today' && day !== 'yesterday') return dateTime(iso, now, locale);
  return `${day.charAt(0).toUpperCase()}${day.slice(1)}, ${clockTime(iso, locale)}`;
}

/** "Today, 9:12 AM to 5:48 PM", both days when they differ, one moment when the times are the same. */
export function spanWords(from: string, to: string, now: Date = new Date(), locale?: string): string {
  const moment = (iso: string) => momentWords(iso, now, locale);
  const clock = (iso: string) => clockTime(iso, locale);
  if (dayWords(from, now, locale) === dayWords(to, now, locale)) return clock(from) === clock(to) ? moment(from) : `${moment(from)} to ${clock(to)}`;
  return `${moment(from)} to ${moment(to)}`;
}

export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** What can be new in a thread, a message or a side note (parts/SideNoteLine.tsx), with these marks. */
export const newsWith = (marks: string): string => `[data-message-article]${marks}, [data-side-note]${marks}`;

/**
 * What the "↓ N new" pill counts and goes to, in thread order, of the
 * messages whose top is below the view (under the pill's band): the arrivals
 * not yet seen on sight (`data-arrival`, design record
 * "inbox-new-in-open-thread": the pill counts only unseen arrivals below);
 * only when none waits there, the messages that were new when the thread
 * opened (`data-new`). An arrival already seen (`data-sighted`) never counts,
 * and neither does a message the person has had on screen this visit
 * (`passed`): once its top was in the view, or the view went past it, it is
 * read as far as the pill is concerned, so scrolling back up never brings it
 * back. `mark` (the tab visible and nothing over the thread) adds what is on
 * screen now to `passed`; scrolled to the end, everything is on screen.
 */
export function newBelow(body: HTMLElement, passed: Set<string>, mark: boolean, watch: PillWatch | null = null): HTMLElement[] {
  // The pane says which messages can count (`watch`): with none left that the person has not passed, nothing is
  // read (most scrolls); else only those articles, never the whole thread.
  const lookUp = watch ? watchedArticles(body, passed, watch) : null;
  if (lookUp && lookUp.arrivals.length === 0 && lookUp.atOpen.length === 0) return [];
  const bottom = shownFeed(body).bottom - PILL_BAND_PX;
  const end = mark && body.scrollHeight > 0 && atEnd(body);
  const below = (selector: string, watched?: HTMLElement[]) =>
    (watched ?? [...body.querySelectorAll<HTMLElement>(selector)]).filter((a) => {
      const id = a.getAttribute('data-message-article') ?? a.getAttribute('data-side-note') ?? '';
      if (passed.has(id)) return false;
      if (end || a.getBoundingClientRect().top <= bottom) {
        if (mark) passed.add(id);
        return false;
      }
      return true;
    });
  const arrivals = below(newsWith('[data-arrival]:not([data-sighted])'), lookUp?.arrivals);
  const atOpen = below(newsWith('[data-new]:not([data-arrival]):not([data-sighted])'), lookUp?.atOpen);
  return arrivals.length > 0 ? arrivals : atOpen;
}

/**
 * What the pill can count, as the pane last drew it (thread/pillWatch.ts): the arrivals (`data-arrival`), the messages
 * new at the open (`data-new`), and each message's drawn article.
 */
export interface PillWatch {
  arrivals: ReadonlySet<string>;
  atOpen: ReadonlySet<string>;
  article: (id: string) => HTMLElement | null;
}

/**
 * The articles the two selectors of `newBelow` would find, by id: drawn in this body, not passed, carrying the same
 * marks (the marks decide, as the selectors did), in the page's order.
 */
function watchedArticles(body: HTMLElement, passed: Set<string>, watch: PillWatch): { arrivals: HTMLElement[]; atOpen: HTMLElement[] } {
  const drawn = (ids: ReadonlySet<string>, fits: (a: HTMLElement) => boolean): HTMLElement[] => {
    const found: HTMLElement[] = [];
    for (const id of ids) {
      if (passed.has(id)) continue;
      const a = watch.article(id);
      if (a && fits(a) && body.contains(a)) found.push(a);
    }
    return found.length > 1 ? found.sort((x, y) => (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)) : found;
  };
  const unsighted = (a: HTMLElement) => a.matches(newsWith(':not([data-sighted])'));
  return {
    arrivals: drawn(watch.arrivals, (a) => unsighted(a) && a.hasAttribute('data-arrival')),
    atOpen: drawn(watch.atOpen, (a) => unsighted(a) && a.hasAttribute('data-new') && !a.hasAttribute('data-arrival')),
  };
}

/** A wire message's question states, for the shared asking rule. */
export const questionStatesOf = (message: InboxMessageWire): InboxQuestionState[] => (message.questions ?? []).map((q) => q.state);

/**
 * A question's empty answer as its card builds it (ui's QuestionBlock:
 * `emptyQuestionAnswer` of the question Viewer indexes from the same body),
 * so a Skip from the open-questions list saves what the card's Skip saves.
 */
export function emptyAnswerFor(message: InboxMessageWire, q: { key: string; prompt: string; question: InboxQuestion }): QuestionAnswer {
  const indexed = indexQuestionBlocks(parseMarkdownToBlocks(message.body, { frontmatter: false }), { decisionLines: false }).find(
    (i) => i.question.key === q.key,
  );
  if (indexed) return emptyQuestionAnswer(indexed);
  const kind = q.question.kind === 'multi' || q.question.kind === 'text' ? q.question.kind : 'single';
  return { v: 1, key: q.key, kind, prompt: capQuestionPrompt(q.prompt), selected: [] };
}

/**
 * The session a Send reaches, when its message names one: the last target's
 * when words or annotations ride on it (`carries`; the latest agent message,
 * or the last pick or skip when the same session wrote both), otherwise the
 * last message a pick or a skip answers (a message that only would have
 * carried words receives nothing, so its session is not asked about). With
 * nothing to send, the latest agent message's.
 */
export function askingSessionOf(thread: InboxThread, options: { skip: ReadonlySet<string>; carries: boolean }): AskingSession | null {
  // Nothing rides on the latest message: the shared rule the list row's delivery uses too (core
  // inbox-delivery), plus the questions the person chose to skip, when any.
  const message = options.carries
    ? sendTargetsOf(thread, options.skip).at(-1)!.message
    : (lastSkipOrPick(thread, options.skip) ?? inboxAskingMessage(thread.messages, questionStatesOf, false, answersItself));
  if (!message) return null;
  if (!isAgentAuthor(message.author) || !message.author.session) return null;
  return { message, session: message.author.session, host: message.author.host ?? '', name: agentName(message.author) };
}

/** The last agent message a pick or a chosen skip answers (null when the person chose no skip: the shared rule decides). */
export function lastSkipOrPick(thread: InboxThread, skip: ReadonlySet<string>): InboxMessageWire | null {
  if (skip.size === 0) return null;
  let found: InboxMessageWire | null = null;
  for (const m of thread.messages) {
    if (!isAgentAuthor(m.author)) continue;
    if ((m.questions ?? []).some((q) => q.state === 'picked' || (q.state === 'open' && skip.has(`${m.id}/${q.key}`)))) found = m;
  }
  return found;
}

/**
 * The other sessions a Send reaches besides the words' (`words`, askingSessionOf): a pick, a skip, an action item
 * or a comment on another session's message rides a reply to that session (sendTargetsOf, routeSendAnnotations).
 * Only those whose message came through a waking connection, which can end (askerCanEnd); each once.
 */
export function otherSendSessions(
  thread: InboxThread,
  options: { skip: ReadonlySet<string>; carries: boolean; records: readonly InboxAnnotationRecord[] },
  words: AskingSession | null,
): AskingSession[] {
  const plain = sendTargetsOf(thread, options.skip).filter(
    (t, index, all) => t.questions.length > 0 || t.skip.length > 0 || t.actions.length > 0 || (options.carries && index === all.length - 1),
  );
  const out: AskingSession[] = [];
  for (const { message } of routeSendAnnotations(thread, plain, options.records).targets) {
    if (!isAgentAuthor(message.author) || !message.author.session || message.wakes !== true) continue;
    const session = message.author.session;
    if (session === words?.session || out.some((s) => s.session === session)) continue;
    out.push({ message, session, host: message.author.host ?? '', name: agentName(message.author) });
  }
  return out;
}

/**
 * A second agent in a thread (handoff "multi-agent-thread-model", option A): an agent message from another
 * session than the thread's first agent (`first`: the root's author, or the session a thread the person started
 * is addressed to). A reply to it goes to that session, so the window names it, not the first agent.
 */
export function isOtherAgent(message: InboxMessageWire | null | undefined, first: { host?: string | null; session?: string | null } | null): boolean {
  if (message?.author.kind !== 'agent' || !first) return false;
  return (message.author.session ?? null) !== (first.session ?? null) || (message.author.host ?? null) !== (first.host ?? null);
}

/** The key a reply of a Send keeps across retries: one per session (a message with no session is its own). */
export function replyKeyOf(message: InboxMessageWire): string {
  return message.author.kind === 'agent' && message.author.session ? `s:${message.author.host ?? ''}\u0000${message.author.session}` : `m:${message.id}`;
}

/** The sessions a comment tags with `@` (ui's `Annotation.mentions`): a tag there sends the whole reply to them. */
export function commentTags(record: InboxAnnotationRecord): string[] {
  const mentions = annotationOf(record)?.mentions;
  return Array.isArray(mentions) ? mentions.filter((id): id is string => typeof id === 'string') : [];
}

export const NO_SENT_ANSWERS: readonly SentAnswerGroup[] = [];
export const NO_QUESTIONS: InboxQuestion[] = [];
export const isSuperseded = (cause: unknown): boolean => cause instanceof InboxApiError && cause.code === 'question_superseded';

/** Each review's outcome: the person's latest verdict reply on it. */
export function reviewOutcomesOf(messages: readonly InboxMessageWire[]): Map<string, ReviewOutcome> {
  const out = new Map<string, ReviewOutcome>();
  for (const m of messages) if (isPersonAuthor(m.author) && m.review_verdict) out.set(m.review_verdict.of, { verdict: m.review_verdict, at: m.created_at });
  return out;
}
