/** Small display helpers for the Inbox window. Pure. */

import { inboxAgentName } from './inbox-types';

/** How the person sees an agent: the name it gave, else its host's name, else "An agent" (core's rule, shared with the server's drafts). */
export const agentName = inboxAgentName;

/** The longest agent name a toast shows; the thread, its rows and the live region say it whole. */
export const INBOX_AGENT_NAME_SHORT_MAX = 40;

let graphemes: Intl.Segmenter | null | undefined;

/**
 * A text's user-perceived characters (Intl.Segmenter graphemes), so a cut never splits
 * an emoji sequence, a flag or an accent; code points where Intl.Segmenter is missing.
 */
export function graphemesOf(text: string): string[] {
  if (graphemes === undefined) graphemes = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;
  return graphemes ? Array.from(graphemes.segment(text), (s) => s.segment) : Array.from(text);
}

/**
 * An agent's name for a one-line place: whole up to `max` characters (user-perceived
 * characters, so an emoji or an accent is never split), else cut to `max` with "…" at
 * its end, at the last space when one is near (design record "inbox-toasts-break-fixes").
 * "Claude Code (worktree agent-a0316994da8440ab5)" -> "Claude Code (worktree agent-a0316994da8…".
 */
export function shortAgentName(name: string, max = INBOX_AGENT_NAME_SHORT_MAX): string {
  const text = name.trim().replace(/\s+/g, ' ');
  const parts = graphemesOf(text);
  if (parts.length <= max) return text;
  const kept = parts.slice(0, max - 1);
  // A word boundary within the last fifth of what is kept reads better than a cut mid-word.
  const space = kept.lastIndexOf(' ');
  const cut = space >= Math.floor((max - 1) * 0.8) ? kept.slice(0, space) : kept;
  return `${cut.join('').replace(/[\s([{\-–—,:;.]+$/u, '')}…`;
}

/**
 * The agent name the Inbox stores (send_message's and card's `agent_name`, the tag list's MCP rows): trimmed, and
 * otherwise whole, so rows, the thread and search have all of it. Only a one-line place (a toast) cuts it, with
 * shortAgentName, when it shows it. (Through 0.28.61 it was stored cut at INBOX_AGENT_NAME_SHORT_MAX.) Null: none given.
 */
export function inboxStoredAgentName(raw: string | null | undefined): string | null {
  const name = raw?.trim();
  return name ? name : null;
}

/*
 * Dates and times. Two kinds of reader, two kinds of helper:
 *  - a PERSON reads it in the window: the helpers below with no `agent` in their name. They use the platform's
 *    Intl.DateTimeFormat in the runtime's own locale (the browser's), so the 12- or 24-hour clock, month names and
 *    day-month order follow the person's setting ("2:20 PM" and "Oct 3" in en-US, "14:20" and "3 oct." in fr-FR).
 *    `locale` pins one (tests pass it; nothing else should need to); absent, the runtime's default.
 *  - an AGENT reads it (a message, a quote's lead, a wake, tool output, a nudge, an exported or archived file, anything
 *    parsed back or compared): the `agent…` helpers, pinned to AGENT_DATE_LOCALE whatever the person's setting or the
 *    server's. Never a person helper for these: a French window would send "20:22" where the store expects "8:22 PM".
 * The runtime's default locale is read once per formatter. A browser tab keeps the locale it started with (a change
 * in the system's language reaches the page on its next load), so caching per tab never shows a stale locale.
 */
export const AGENT_DATE_LOCALE = 'en-US';

/** A date as the helpers take it: an ISO string, epoch milliseconds or a Date. */
export type DateInput = string | number | Date;

/**
 * The cached Intl.DateTimeFormat for `options` in `locale`: building one per call is slow in lists. The key is the
 * locale and the whole options object, so a `timeZone` (or any other option) gets its own formatter.
 */
const DATE_FORMATS = new Map<string, Intl.DateTimeFormat>();
export function dateFormat(options: Intl.DateTimeFormatOptions, locale?: string): Intl.DateTimeFormat {
  const key = `${locale ?? ''}\u0000${JSON.stringify(options)}`;
  let format = DATE_FORMATS.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, options);
    DATE_FORMATS.set(key, format);
  }
  return format;
}

const dateOf = (at: DateInput): Date | null => {
  const date = at instanceof Date ? at : new Date(at);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** `options` applied to `at` in `locale`; '' for a date that is not one. Private: callers use a named helper. */
function formatWith(at: DateInput, options: Intl.DateTimeFormatOptions, locale?: string): string {
  const date = dateOf(at);
  return date ? dateFormat(options, locale).format(date) : '';
}

const TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
const DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
const DAY_YEAR_OPTIONS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };
const DAY_TIME_OPTIONS: Intl.DateTimeFormatOptions = { ...DAY_OPTIONS, ...TIME_OPTIONS };
const DAY_YEAR_TIME_OPTIONS: Intl.DateTimeFormatOptions = { ...DAY_YEAR_OPTIONS, ...TIME_OPTIONS };
const FULL_OPTIONS: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' };
// Counts stay en-US for now: this change is about dates and times; a count's separators are another change.
const COUNT = new Intl.NumberFormat('en-US');

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/**
 * Whether `locale` (absent: the runtime's) resolves to an English one ("en", "en-US", "en-GB" …): there a day and its
 * time keep the Inbox's own ", " join rather than Intl's " at ".
 */
export function isEnglishDateLocale(locale?: string): boolean {
  return /^en(?:-|$)/i.test(dateFormat(TIME_OPTIONS, locale).resolvedOptions().locale);
}

/** "Oct 3" this year, "Sep 2, 2025" another year: a day that never reads as this year's when it is not. */
function dayOf(date: Date, now: Date, locale?: string): string {
  return dateFormat(date.getFullYear() === now.getFullYear() ? DAY_OPTIONS : DAY_YEAR_OPTIONS, locale).format(date);
}

/**
 * "Oct 3, 10:42 AM" this year, "Sep 2, 2025, 10:42 AM" another: a day and its time together.
 * Other languages: ONE Intl format with the date and time fields, so the locale joins them its own way ("10 oct. à
 * 20:22", "10月10日 20:22"); a ", " between two separate formats reads wrongly there ("10月10日, 20:22").
 * English: the day, ", ", the time, as the Inbox has always written it. Intl's own English join is " at " ("Oct 3 at
 * 10:42 AM"), and English windows (and the agent-facing form, which is en-US) keep exactly what they showed before.
 */
function dayAndTime(date: Date, now: Date, locale?: string): string {
  const thisYear = date.getFullYear() === now.getFullYear();
  if (isEnglishDateLocale(locale)) return `${dayOf(date, now, locale)}, ${dateFormat(TIME_OPTIONS, locale).format(date)}`;
  return dateFormat(thisYear ? DAY_TIME_OPTIONS : DAY_YEAR_TIME_OPTIONS, locale).format(date);
}

/**
 * "Nov 2, 9:00 AM": a month, day and time, never a year, joined as `dateTime` joins them (English ", ", other
 * languages the locale's own form: "2 nov., 09:00" or "11月2日 9:00").
 */
export function monthDayTime(at: DateInput, locale?: string): string {
  const date = dateOf(at);
  if (!date) return '';
  if (isEnglishDateLocale(locale)) return `${dateFormat(DAY_OPTIONS, locale).format(date)}, ${dateFormat(TIME_OPTIONS, locale).format(date)}`;
  return dateFormat(DAY_TIME_OPTIONS, locale).format(date);
}

/** "10:42 AM" today, "Oct 3" before, "Sep 2, 2025" in another year. */
export function shortTime(iso: string, now: Date = new Date(), locale?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return sameDay(date, now) ? dateFormat(TIME_OPTIONS, locale).format(date) : dayOf(date, now, locale);
}

/**
 * When something happened, as a line in a thread says it: "8:22 PM" today,
 * "Oct 10, 8:22 PM" another day, "Sep 2, 2025, 8:22 PM" another year. A
 * yesterday's message and today's reply never both read "8:22 PM".
 */
export function whenTime(iso: string, now: Date = new Date(), locale?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return sameDay(date, now) ? dateFormat(TIME_OPTIONS, locale).format(date) : dayAndTime(date, now, locale);
}

/**
 * `whenTime` for words an AGENT reads (a reply quote's lead, a file's "in your 8:47 PM message", the viewing line):
 * always en-US, "8:22 PM", "Oct 10, 8:22 PM", "Sep 2, 2025, 8:22 PM", whatever the person's locale. The store checks
 * this shape (uploads.ts INBOX_VIEWING_TIME).
 */
export function agentWhenTime(iso: string, now: Date = new Date()): string {
  return whenTime(iso, now, AGENT_DATE_LOCALE);
}

/** `clockTime` for words an AGENT reads (a nudge's "since 8:05 PM"): always en-US. */
export function agentClockTime(at: DateInput): string {
  return formatWith(at, TIME_OPTIONS, AGENT_DATE_LOCALE);
}

/** "Friday, October 10, 2026 at 8:22 PM": the whole moment, for a time's hover text. */
export function fullTime(iso: string, locale?: string): string {
  return formatWith(iso, FULL_OPTIONS, locale);
}

/** "1,284": a count with its thousands separated. */
export function formatCount(n: number): string {
  return COUNT.format(n);
}

/** "today", "yesterday", else "Oct 3": a day in a sentence ("Asked by Claude Code, today"). */
export function dayWords(iso: string, now: Date = new Date(), locale?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(now) - start(date)) / 86_400_000);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return dayOf(date, now, locale);
}

/** "Oct 3, 10:42 AM": a day and a time ("Sep 2, 2025, 10:42 AM" in another year). */
export function dateTime(iso: string, now: Date = new Date(), locale?: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : dayAndTime(date, now, locale);
}

/** Always the clock time ("10:42 AM"), for lines that say when within a thread. `timeZone`: in that zone, not the computer's. */
export function clockTime(at: DateInput, locale?: string, timeZone?: string): string {
  return formatWith(at, timeZone ? { ...TIME_OPTIONS, timeZone } : TIME_OPTIONS, locale);
}

/** "Oct 3" this year, "Sep 2, 2025" another year: the day alone. */
export function dayDate(at: DateInput, now: Date = new Date(), locale?: string): string {
  const date = dateOf(at);
  return date ? dayOf(date, now, locale) : '';
}

/** "Oct 3": a month and day, never a year. */
export function monthDay(at: DateInput, locale?: string): string {
  return formatWith(at, DAY_OPTIONS, locale);
}

/** "Oct 3, 2026": a month, day and year. */
export function monthDayYear(at: DateInput, locale?: string): string {
  return formatWith(at, DAY_YEAR_OPTIONS, locale);
}

/**
 * "Oct 3, 10:42 AM" as ONE Intl format (en-US: "Oct 3 at 10:42 AM" in current browsers): for the places that always
 * wrote it with toLocaleString's own join, so they read as before. A new place wants `dateTime`.
 */
export function monthDayClock(at: DateInput, locale?: string): string {
  return formatWith(at, DAY_TIME_OPTIONS, locale);
}

/** "Fri, Oct 3". `timeZone`: in that zone, not the computer's. */
export function weekdayMonthDay(at: DateInput, locale?: string, timeZone?: string): string {
  const options: Intl.DateTimeFormatOptions = { weekday: 'short', ...DAY_OPTIONS };
  return formatWith(at, timeZone ? { ...options, timeZone } : options, locale);
}

/** "Friday" (long), "Fri" (short), "F" (narrow): the day of the week alone. */
export function weekdayName(at: DateInput, width: 'long' | 'short' | 'narrow' = 'short', locale?: string): string {
  return formatWith(at, { weekday: width }, locale);
}

/** "3" (the 3rd): the day of the month alone. */
export function dayOfMonth(at: DateInput, locale?: string): string {
  return formatWith(at, { day: 'numeric' }, locale);
}

/** "3 PM": the hour alone, as a chart's axis says it. */
export function hourOfDay(at: DateInput, locale?: string): string {
  return formatWith(at, { hour: 'numeric' }, locale);
}

/** "Oct 3, 2026, 10:42 AM": the medium date and short time styles together, for a moment's hover text. */
export function mediumDateTime(at: DateInput, locale?: string): string {
  return formatWith(at, { dateStyle: 'medium', timeStyle: 'short' }, locale);
}

/** "2 questions" from two up (the count in plain words); nothing for one or none. */
export function questionCount(open: number): string {
  return open >= 2 ? `${formatCount(open)} questions` : '';
}

/**
 * A row's count of what waits on the person (approval "inbox-next-actions"):
 * "2 questions" as before, and an action item always named ("1 action item", "1 question,
 * 2 action items"), since it says why the agent waits before the thread is opened.
 * `open` counts questions and action items together, as the list's summary does.
 */
export function waitCount(open: number, actions = 0): string {
  const todos = Math.min(Math.max(actions, 0), open);
  const questions = open - todos;
  if (todos === 0) return questionCount(questions);
  const todoWords = `${formatCount(todos)} action item${todos === 1 ? '' : 's'}`;
  if (questions === 0) return todoWords;
  return `${formatCount(questions)} question${questions === 1 ? '' : 's'}, ${todoWords}`;
}

/** "1 thread", "1,284 threads". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

/** "412.6 MB", "3.1 KB", "512 B". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

/** An absolute path with the home folder written as `~`. */
export function tildePath(path: string, home: string | null | undefined): string {
  if (!home) return path;
  const trimmed = home.replace(/[\\/]+$/, '');
  if (path === trimmed) return '~';
  if (path.startsWith(`${trimmed}/`) || path.startsWith(`${trimmed}\\`)) return `~${path.slice(trimmed.length)}`;
  return path;
}
