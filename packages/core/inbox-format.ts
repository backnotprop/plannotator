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

/**
 * Every date and time a PERSON reads in the window goes through here: the platform's Intl.DateTimeFormat in the
 * runtime's own locale (the browser's), so the 12- or 24-hour clock, month names and day-month order follow the
 * person's setting ("2:20 PM" and "Oct 3" in en-US, "14:20" and "3 oct." in fr-FR). `locale` is for tests and
 * callers that must pin one; absent, the runtime's default. Never for what an agent reads (tool output, wake lines,
 * exported files): those keep their own fixed formats. Formatters are cached: building one per call is slow in lists.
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

/** One date or time in the person's locale with Intl's options; '' for a date that is not one. */
export function formatDate(at: Date | number | string, options: Intl.DateTimeFormatOptions, locale?: string): string {
  const date = at instanceof Date ? at : new Date(at);
  return Number.isNaN(date.getTime()) ? '' : dateFormat(options, locale).format(date);
}

export const TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
export const DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
export const DAY_YEAR_OPTIONS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };
const FULL_OPTIONS: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' };
// Counts stay en-US for now: this change is about dates and times; a count's separators are another change.
const COUNT = new Intl.NumberFormat('en-US');

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "Oct 3" this year, "Sep 2, 2025" another year: a day that never reads as this year's when it is not. */
function dayOf(date: Date, now: Date, locale?: string): string {
  return dateFormat(date.getFullYear() === now.getFullYear() ? DAY_OPTIONS : DAY_YEAR_OPTIONS, locale).format(date);
}

/**
 * "Oct 3, 10:42 AM" this year, "Sep 2, 2025, 10:42 AM" another: the day and the time, each in the locale's own
 * format, joined by a comma. Not one combined Intl format: en-US's reads "Oct 3 at 10:42 AM", and en-US stays as it was.
 */
function dayAndTime(date: Date, now: Date, locale?: string): string {
  return `${dayOf(date, now, locale)}, ${dateFormat(TIME_OPTIONS, locale).format(date)}`;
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

/** "Friday, October 10, 2026 at 8:22 PM": the whole moment, for a time's hover text. */
export function fullTime(iso: string, locale?: string): string {
  return formatDate(iso, FULL_OPTIONS, locale);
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

/** Always the clock time ("10:42 AM"), for lines that say when within a thread. */
export function clockTime(iso: string, locale?: string): string {
  return formatDate(iso, TIME_OPTIONS, locale);
}

/** "Oct 3" this year, "Sep 2, 2025" another year: the day alone. */
export function dayDate(iso: string, now: Date = new Date(), locale?: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : dayOf(date, now, locale);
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
