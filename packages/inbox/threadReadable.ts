/**
 * An opened thread is read by its pane, and by the window around the pane, where one field it cannot read would take
 * the whole page down. Such a field reads as absent; what reads well stays the same object.
 */
import type { InboxMessageWire, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import type { ThreadModel } from '@plannotator/core/inbox-wire-models';
import { object, readableRow, text, type Said } from './listReadable';

type Rule = readonly [fine: (value: unknown) => boolean, absent: unknown];
type Rules<T> = { [K in keyof T]?: Rule };

const maybe = (fine: (value: unknown) => boolean, absent: unknown): Rule => [(value) => value == null || fine(value), absent];
const words = maybe(text, null);
const thing = maybe((value) => object(value) !== null, undefined);
const texts = maybe((value) => Array.isArray(value) && value.every(text), undefined);
const things = maybe((value) => Array.isArray(value) && value.every((one) => object(one) !== null), undefined);
const NOBODY = { kind: 'agent', host: null, session: null, name: null };
const EPOCH = new Date(0).toISOString();

const QUESTION: Rules<InboxQuestion> = {
  prompt: [text, ''],
  context: words,
  recommendation: words,
  suggested_text: words,
  stopped: words,
  picked_at: words,
  set_aside_at: words,
  choices: [(value) => Array.isArray(value) && value.every((one) => text(object(one)?.label)), []],
  holds_up: [(value) => Array.isArray(value) && value.every(text), []],
  answer: maybe((value) => { const said = object(value)?.selected; return Array.isArray(said) && said.every(text); }, null),
  picked_by: maybe((value) => object(value) !== null, null),
  superseded_by: maybe((value) => object(value) !== null, null),
  answered_in_reply: thing,
  action: thing,
  action_result: thing,
  attachment: thing,
  dont_ask: thing,
  stand_in: thing,
};

const MESSAGE: Rules<InboxMessageWire> = {
  body: [text, ''],
  created_at: [text, EPOCH],
  author: [(value) => text(object(value)?.kind), NOBODY],
  subject: words,
  thread_name: words,
  reply_to: words,
  resolved_at: words,
  taken_back_at: words,
  person_read_at: words,
  alert_held_until: maybe(text, undefined),
  own_words: maybe(text, undefined),
  ack_of: maybe(text, undefined),
  moved_to: thing,
  look: thing,
  looked: thing,
  look_seen: thing,
  approvals: thing,
  ship_it: thing,
  coordinator_note: thing,
  ack: thing,
  delivery: thing,
  read_by_agent: thing,
  cloud_wake: thing,
  guide: thing,
  quote: thing,
  to: thing,
  from_project: thing,
  viewing: thing,
  sketch: thing,
  sent_from: thing,
  launch: thing,
  scheduled_run: thing,
  scheduled_change: thing,
  handoff: thing,
  skill_reaction: thing,
  picture_it: thing,
  page_actions: maybe((value) => Array.isArray(object(value)?.actions), undefined),
  removed: things,
  moves: things,
  attachments: things,
  inline_images: things,
  live_sites: things,
  tags: things,
  set_aside: texts,
  reopened: texts,
  not_marked: texts,
  reask: texts,
  supersedes: texts,
  done: texts,
  action_report: texts,
  review_comments_of: texts,
};

const THREAD: Rules<InboxThread> = {
  subject: words,
  thread_name: words,
  resolved_at: words,
  priority_by: thing,
  swarm: thing,
  pull_keys: texts,
};

function mended<T extends object>(value: T, rules: Rules<T>): T {
  let next: T | null = null;
  for (const [field, [fine, absent]] of Object.entries(rules) as [keyof T, Rule][]) if (!fine(value[field])) (next ??= { ...value })[field] = absent as T[keyof T];
  return next ?? value;
}

/** Each entry read by `each`, those it cannot read left out; the same list when every entry reads well. */
function eachOf<T>(list: T[], each: (one: T) => T | null): T[] {
  const read = list.map(each);
  return read.every((one, index) => one !== null && one === list[index]) ? list : read.filter((one) => one !== null);
}

const question = (one: InboxQuestion) => (object(one) && text(one.key) ? mended(one, QUESTION) : null);

function message(one: InboxMessageWire): InboxMessageWire | null {
  if (!object(one) || !text(one.id)) return null;
  let next = mended(one, MESSAGE);
  for (const field of ['questions', 'actions'] as const) {
    const said: unknown = next[field];
    if (said === undefined) continue;
    const read = Array.isArray(said) ? eachOf(said as InboxQuestion[], question) : undefined;
    if (read !== said) next = { ...next, [field]: read };
  }
  return next;
}

/** The read with every field the window draws from; null when none of its messages can be read, which is no thread. */
export function readableThread(threadId: string, model: ThreadModel): ThreadModel | null {
  const said = model.thread;
  if (!object(said) || !Array.isArray(said.messages)) return null;
  const messages = eachOf(said.messages, message);
  if (messages.length === 0 && said.messages.length > 0) return null;
  const project = said.project as unknown as Said | null;
  let thread = mended(said, THREAD);
  if (messages !== said.messages) thread = { ...thread, messages };
  if (!text(said.thread_id)) thread = { ...thread, thread_id: threadId };
  if (!text(project?.id) || !text(project?.name)) thread = { ...thread, project: { ...object(project), id: text(project?.id) ? project.id : '', name: text(project?.name) ? project.name : '' } as InboxThread['project'] };
  const row = model.row && readableRow(model.row);
  return thread === said && row === model.row ? model : { ...model, thread, ...(row === model.row ? {} : { row }) };
}
