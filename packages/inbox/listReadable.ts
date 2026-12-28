/**
 * The window sorts, groups and counts over the whole list, outside a row's own safety net: there one field it cannot
 * read would take every row down. Such a field reads as absent; a row that reads well stays the same object.
 */
import { inboxSectionOf } from '@plannotator/core/inbox-list';
import type { InboxListDeltaModel } from '@plannotator/core/inbox-list-delta';
import { INBOX_SECTIONS, type InboxListRow } from '@plannotator/core/inbox-types';
import { debugNote } from './debugLog';

export type Said = Record<string, unknown>;
type Fine = (value: unknown) => boolean;
/** What reads well, and what stands in for a value that does not. */
type Rule = readonly [fine: Fine, absent: (value: unknown, row: Said) => unknown];

export const object = (value: unknown): Said | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Said) : null);
export const text = (value: unknown): value is string => typeof value === 'string';
const number = (value: unknown): value is number => typeof value === 'number';
const listOf = (value: unknown, each: Fine) => Array.isArray(value) && value.every(each);
const maybe = (fine: Fine): Fine => (value) => value == null || fine(value);
const words = maybe(text);

const none = () => undefined;
const nothing = () => null;
const lost = (value: unknown, each: Fine) => (Array.isArray(value) ? value.filter(each) : []);
/** An optional part of the row: whole, or left out. */
const part = (fine: Fine = () => true): Rule => [maybe((value) => object(value) !== null && fine(value)), none];
const has = (...fields: string[]): Fine => (value) => fields.every((field) => text(object(value)?.[field]));

const AUTHOR = ['host', 'session', 'name'] as const;
const COUNTS = ['actions', 'approvals', 'staged'] as const;
const oneAgent: Fine = (value) => object(value) !== null && AUTHOR.every((field) => words(object(value)![field]));
const oneWait: Fine = (value) => has('prompt')(value) && words(object(value)!.stopped) && listOf(object(value)!.holds_up, text);
const time = (_: unknown, row: Said) => [row.last_at, row.created_at].find(text) ?? new Date(0).toISOString();
const wordsOf = (said: Said | null, fields: readonly string[]) => Object.fromEntries(fields.filter((field) => said && field in said).map((field) => [field, text(said![field]) ? said![field] : null]));

const RULES: Partial<Record<keyof InboxListRow, Rule>> = {
  created_at: [text, time],
  last_at: [text, time],
  // Absent is not null here: the window takes only null for "not archived" and "nothing sent".
  resolved_at: [(value) => value === null || text(value), nothing],
  subject: [words, nothing],
  thread_name: [words, nothing],
  latest_preview: [words, nothing],
  waiting_since: [words, nothing],
  last_agent_at: [words, nothing],
  read_at: [words, nothing],
  pinned_at: [words, nothing],
  snooze_back: [words, nothing],
  acted_at: [words, none],
  machine: [words, none],
  unseen: [maybe(number), () => 0],
  message_count: [maybe(number), () => 0],
  latest_command: [maybe(number), none],
  subject_line: [words, none],
  author: [
    (value) => text(object(value)?.kind) && oneAgent(value),
    (value) => ({ kind: 'agent', host: null, session: null, name: null, ...object(value), ...wordsOf(object(value), AUTHOR), ...(text(object(value)?.kind) ? {} : { kind: 'agent' }) }),
  ],
  project: [has('id', 'name'), (value) => ({ ...object(value), id: text(object(value)?.id) ? object(value)!.id : '', name: text(object(value)?.name) ? object(value)!.name : '' })],
  questions: [
    (value) => {
      const said = object(value);
      return said !== null && number(said.open) && number(said.picked) && listOf(said.holds_up, text) && words(said.prompt) && COUNTS.every((field) => maybe(number)(said[field]));
    },
    (value) => {
      const said = object(value) ?? {};
      const counts = Object.fromEntries(COUNTS.filter((field) => number(said[field])).map((field) => [field, said[field]]));
      return { open: number(said.open) ? said.open : 0, picked: number(said.picked) ? said.picked : 0, stopped: said.stopped === true, holds_up: lost(said.holds_up, text), prompt: text(said.prompt) ? said.prompt : null, ...counts };
    },
  ],
  waits: [maybe((value) => listOf(value, oneWait)), (value) => lost(value, oneWait)],
  sent: [
    (value) => value === null || (has('at')(value) && words(object(value)!.checked_at) && maybe((all) => listOf(all, oneAgent))(object(value)!.recipients)),
    (value) => (has('at')(value) ? { ...object(value), checked_at: text(object(value)!.checked_at) ? object(value)!.checked_at : null, recipients: undefined } : null),
  ],
  tags: [maybe((value) => listOf(value, text)), (value) => lost(value, text)],
  hide_pulls: [maybe((value) => listOf(value, text)), (value) => lost(value, text)],
  participants: [maybe((value) => listOf(value, oneAgent)), none],
  addressee: [maybe((value) => has('host', 'session')(value)), nothing],
  snoozed: [maybe(has('until')), nothing],
  unsent: [maybe((value) => object(value) !== null), nothing],
  ack: [maybe(has('label', 'at')), nothing],
  priority: part(has('at')),
  last_sent: part(has('at', 'text')),
  last_agent: part((value) => words(object(value)!.host) && words(object(value)!.name) && words(object(value)!.session)),
  pulls: part((value) => number(object(value)!.count) && has('key', 'state')(object(value)!.headline) && maybe((all) => listOf(all, (one) => object(one) !== null))(object(value)!.items)),
  ship_it: part(),
  done: part((value) => has('at')(value) && has('kind')(object(value)!.how)),
  delivery: part(has('state')),
  plan_limit: part(has('state', 'plan')),
  waiting_on: part(has('what')),
  steps_count: part((value) => number(object(value)!.done) && number(object(value)!.total)),
  steps_progress: part((value) => number(object(value)!.done) && number(object(value)!.total) && words(object(value)!.doing)),
  grid_seen: part(),
  grid_nudge: part(has('to')),
  super: part(has('id')),
  later: part(has('id', 'send_at', 'state')),
};
const FIELDS = Object.entries(RULES) as [string, Rule][];

const told = new Set<string>();
/** A line in the debug log, once for each thread and what was wrong with it: the fields' names, never what they hold. */
function tell(ev: 'row_mended' | 'row_dropped', thread: string | null, fields: string[]) {
  const key = `${ev} ${thread} ${fields.join()}`;
  if (told.has(key)) return;
  if (told.size >= 200) told.clear();
  told.add(key);
  debugNote(ev, { ...(thread === null ? {} : { thread }), fields });
}

/** What each row read as: a row a later list brings unchanged is the same object, so only new and changed rows are checked. */
const readBefore = new WeakMap<object, InboxListRow | null>();

/** The row with every field the whole list reads; null for one without a thread id, which nothing could open. */
export function readableRow(row: InboxListRow): InboxListRow | null {
  const said = object(row);
  if (!said) return checkedRow(row);
  let read = readBefore.get(said);
  if (read === undefined) readBefore.set(said, (read = checkedRow(row)));
  return read;
}

function checkedRow(row: InboxListRow): InboxListRow | null {
  const said = object(row);
  if (!said || !text(said.thread_id)) {
    tell('row_dropped', null, ['thread_id']);
    return null;
  }
  let mended: Said | null = null;
  const fields: string[] = [];
  for (const [field, [fine, absent]] of FIELDS)
    if (!fine(said[field])) {
      (mended ??= { ...said })[field] = absent(said[field], said);
      fields.push(field);
    }
  // Where the row's own facts put it: a thread that waits on the person stays with those that do.
  if (!INBOX_SECTIONS.some(({ id }) => id === said.section)) {
    mended ??= { ...said };
    mended.section = inboxSectionOf(mended as unknown as InboxListRow);
    fields.push('section');
  }
  if (!mended) return row;
  tell('row_mended', said.thread_id, fields);
  return mended as unknown as InboxListRow;
}

export function readableRows(rows: InboxListRow[]): InboxListRow[] {
  const read = rows.map(readableRow);
  return read.every((row, index) => row !== null && row === rows[index]) ? rows : read.filter((row) => row !== null);
}

export function readableList<M extends InboxListDeltaModel>(model: M): M {
  const sections = model.sections.map((section) => {
    const threads = readableRows(section.threads);
    return threads === section.threads ? section : { ...section, threads };
  });
  const lists = (['snoozed', 'pins', 'coordinator_rows'] as const).flatMap((name) => {
    const rows = model[name];
    const read = rows && readableRows(rows);
    return read === rows ? [] : [[name, read] as const];
  });
  if (lists.length === 0 && sections.every((section, index) => section === model.sections[index])) return model;
  return { ...model, sections, ...Object.fromEntries(lists) };
}
