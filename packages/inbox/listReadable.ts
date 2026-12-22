/**
 * The window sorts, groups and counts over the whole list, outside a row's own safety net: there one field it cannot
 * read would take every row down. Such a field reads as absent; a row that reads well stays the same object.
 */
import type { InboxListDeltaModel } from '@plannotator/core/inbox-list-delta';
import type { InboxListRow } from '@plannotator/core/inbox-types';

type Said = Record<string, unknown>;
const object = (value: unknown): Said | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Said) : null);
const text = (value: unknown): value is string => typeof value === 'string';
const listOf = (value: unknown, each: (one: unknown) => boolean) => value === undefined || (Array.isArray(value) && value.every(each));

const FINE: Record<string, (value: unknown) => boolean> = {
  created_at: text,
  last_at: text,
  section: text,
  resolved_at: (value) => value === null || text(value),
  author: (value) => text(object(value)?.kind),
  project: (value) => text(object(value)?.id) && text(object(value)?.name),
  questions: (value) => typeof object(value)?.open === 'number' && typeof object(value)?.picked === 'number' && Array.isArray(object(value)?.holds_up),
  tags: (value) => listOf(value, text),
  participants: (value) => listOf(value, (one) => object(one) !== null),
  snoozed: (value) => value == null || text(object(value)?.until),
};
const FIELDS = Object.entries(FINE);

function absent(field: string, row: Said): unknown {
  const said = object(row[field]);
  const count = (value: unknown) => (typeof value === 'number' ? value : 0);
  if (field === 'created_at' || field === 'last_at') return [row.last_at, row.created_at].find(text) ?? new Date(0).toISOString();
  if (field === 'section') return 'new';
  if (field === 'author') return { kind: 'agent', host: null, session: null, name: null };
  if (field === 'project') return { ...said, id: text(said?.id) ? said.id : '', name: text(said?.name) ? said.name : '' };
  if (field === 'questions') return { ...said, open: count(said?.open), picked: count(said?.picked), stopped: said?.stopped === true, holds_up: Array.isArray(said?.holds_up) ? said.holds_up : [], prompt: said?.prompt ?? null };
  return field === 'resolved_at' || field === 'snoozed' ? null : undefined;
}

/** The row with every field the whole list reads; null for one without a thread id, which nothing could open. */
export function readableRow(row: InboxListRow): InboxListRow | null {
  const said = object(row);
  if (!said || !text(said.thread_id)) return null;
  let mended: Said | null = null;
  for (const [field, fine] of FIELDS) if (!fine(said[field])) (mended ??= { ...said })[field] = absent(field, said);
  return mended ? (mended as unknown as InboxListRow) : row;
}

function readableRows(rows: InboxListRow[]): InboxListRow[] {
  const read = rows.map(readableRow);
  return read.every((row, index) => row === rows[index]) ? rows : read.filter((row) => row !== null);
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
