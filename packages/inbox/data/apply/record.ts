import { isPersonAuthor } from '@plannotator/core/inbox-types';
import type { InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import type { InboxEvent, ThreadModel } from '../../api';
import { splitMessageActions } from '../../actions';
import { isInboxRunNote } from '@plannotator/core/inbox-run-note';

export type HeldThread = ThreadModel & { applied?: Readonly<Record<string, number>>; sentWith?: Readonly<Record<string, number>>; saved?: Readonly<Record<string, number>> };

export type RecordOutcome = { kind: 'none' } | { kind: 'applied'; model: HeldThread } | { kind: 'reread' };

const NONE: RecordOutcome = { kind: 'none' };
const REREAD: RecordOutcome = { kind: 'reread' };

const isAckNote = (m: { author: { kind: string }; ack_of?: string | null }) => isPersonAuthor(m.author) && typeof m.ack_of === 'string' && m.ack_of !== '';

export function withQuestion(message: InboxMessageWire, question: InboxQuestion): InboxMessageWire {
  const all = [...(message.questions ?? []), ...(message.actions ?? [])];
  const at = all.findIndex((q) => q.key === question.key);
  if (at >= 0 && all[at]!.revision > question.revision) return message;
  if (at >= 0) all[at] = question;
  else all.push(question);
  const { actions: _actions, questions: _questions, ...rest } = message;
  return splitMessageActions({ ...rest, questions: all });
}

const questionsAndActions = (m: InboxMessageWire) => [...(m.questions ?? []), ...(m.actions ?? [])];
const hasClosedQuestion = (m: InboxMessageWire) => questionsAndActions(m).some((q) => q.state === 'closed');
const keepsState = (q: InboxQuestion) => q.state === 'superseded' || q.state === 'closed' || q.state === 'answered_in_reply';
const closeQuestion = (q: InboxQuestion): InboxQuestion => (keepsState(q) ? q : { ...q, state: 'closed' });

function closedByArchive(message: InboxMessageWire, archiveSeq: number): InboxMessageWire {
  if ((message.seq ?? archiveSeq) >= archiveSeq || questionsAndActions(message).every(keepsState)) return message;
  return { ...message, ...(message.questions ? { questions: message.questions.map(closeQuestion) } : {}), ...(message.actions ? { actions: message.actions.map(closeQuestion) } : {}) };
}

const withApplied = (model: HeldThread, id: string, seq: number): Readonly<Record<string, number>> => ({ ...model.applied, [id]: Math.max(seq, model.applied?.[id] ?? 0) });

export function withSavedQuestions(model: HeldThread, messageId: string, questions: readonly InboxQuestion[]): HeldThread {
  const messages = model.thread.messages.map((m) => (m.id === messageId ? questions.reduce(withQuestion, m) : m));
  const saved = { ...model.saved, ...Object.fromEntries(questions.map((q) => [`${messageId}/${q.key}`, q.revision])) };
  return { ...model, thread: { ...model.thread, messages }, saved };
}

export function recordMovesFiles(model: HeldThread, event: InboxEvent): boolean {
  const thread = model.thread;
  if (event.kind === 'annotation') return event.annotation.thread_id === thread.thread_id;
  if (event.kind !== 'message' || event.message.thread_id !== thread.thread_id) return false;
  const record = event.message;
  if (event.first) return (record.attachments?.length ?? 0) === 0 && (record.inline_images?.length ?? 0) === 0;
  const root = record.id === thread.thread_id ? thread.messages.find((m) => m.id === record.id) : undefined;
  return root !== undefined && (record.agent_checked_seq ?? null) !== (root.agent_checked_seq ?? null);
}

function withApprovalWaits(messages: InboxMessageWire[], waits: (message: InboxMessageWire) => boolean): InboxMessageWire[] {
  if (messages.every((m) => (m.approval_waits === true) === waits(m))) return messages;
  return messages.map((m) => {
    if ((m.approval_waits === true) === waits(m)) return m;
    const { approval_waits: _was, ...rest } = m;
    return waits(m) ? { ...rest, approval_waits: true } : rest;
  });
}

export function applyRecord(model: HeldThread, event: InboxEvent): RecordOutcome {
  const out = placeRecord(model, event);
  if (out.kind !== 'applied' || event.kind !== 'message') return out;
  const { thread } = out.model;
  const messages = withApprovalWaits(thread.messages, (m) => event.approval_waits?.includes(m.id) === true);
  return messages === thread.messages ? out : { kind: 'applied', model: { ...out.model, thread: { ...thread, messages } } };
}

function placeRecord(model: HeldThread, event: InboxEvent): RecordOutcome {
  const thread = model.thread;
  if ((event.kind === 'message' || event.kind === 'question') && event.seq <= model.cursor) return NONE;
  if (event.kind === 'message') {
    const record = event.message;
    if (record.thread_id !== thread.thread_id) return NONE;
    // A replacement could belong in the omitted history. Get the complete
    // thread before placing it or changing the size of the gap.
    if (thread.message_window || isAckNote(record)) return REREAD;
    // The Inbox's quiet note to an agent whose questions moved: never listed in the thread (the read leaves it out).
    if (isPersonAuthor(record.author) && record.moved_note) return NONE;
    // The report of a command the person ran, or a secret they saved: its card shows it (the read leaves it out too).
    if (isInboxRunNote(record)) return NONE;
    const at = thread.messages.findIndex((m) => m.id === record.id);
    const before = at >= 0 ? thread.messages[at]! : undefined;
    if ((model.applied?.[record.id] ?? -1) >= event.seq) return NONE;
    if (record.taken_back_at) {
      if (record.id === thread.thread_id) return REREAD;
      if (!before) return { kind: 'applied', model: { ...model, applied: withApplied(model, record.id, event.seq) } };
      const messages = thread.messages.filter((m) => m.id !== record.id);
      return { kind: 'applied', model: { ...model, thread: { ...thread, messages }, applied: withApplied(model, record.id, event.seq) } };
    }
    if ((record.ack?.at ?? null) !== (before?.ack?.at ?? null) || (record.ack && before?.ack && record.ack.reaction !== before.ack.reaction)) {
      if (record.ack || before?.ack) return REREAD;
    }
    if (record.id === thread.thread_id && before && (record.subject ?? null) !== (before.subject ?? null)) return REREAD;
    // Where the thread's questions moved, gained or dropped: the read serves that thread's name and whether it is open.
    if (record.id === thread.thread_id && before && (record.moved_to?.thread_id ?? null) !== (before.moved_to?.thread_id ?? null)) return REREAD;
    const seq = before?.seq ?? (event.first ? event.seq : undefined);
    const next: InboxMessageWire = {
      ...record,
      ...(before?.questions ? { questions: before.questions } : {}),
      ...(before?.actions ? { actions: before.actions } : {}),
      ...(seq === undefined ? {} : { seq }),
      ...(isPersonAuthor(record.author) ? { sent_annotations: before?.sent_annotations ?? model.sentWith?.[record.id] ?? 0 } : {}),
      ...(before?.ack && record.ack ? { ack: before.ack } : {}),
      // The stored line has no served `open` / `name`: keep the read's (same thread, checked above).
      ...(before?.moved_to && record.moved_to ? { moved_to: before.moved_to } : {}),
    };
    let messages = [...thread.messages];
    if (before) messages[at] = next;
    else {
      const after = seq === undefined ? -1 : messages.findIndex((m) => (m.seq ?? -1) > seq);
      messages.splice(after < 0 ? messages.length : after, 0, next);
    }
    let head = thread;
    if (record.id === thread.thread_id && before) {
      const archived = record.resolved_at !== null && thread.resolved_at === null;
      if (record.resolved_at === null && thread.resolved_at !== null && messages.some(hasClosedQuestion)) return REREAD;
      if (archived) messages = messages.map((m) => closedByArchive(m, event.seq));
      head = {
        ...thread,
        resolved_at: record.resolved_at,
        thread_name: record.thread_name ?? null,
        archive_seq: archived ? event.seq : record.resolved_at === null ? null : (thread.archive_seq ?? null),
      };
    }
    return { kind: 'applied', model: { ...model, thread: { ...head, messages }, applied: withApplied(model, record.id, event.seq) } };
  }
  if (event.kind === 'question') {
    if (event.thread_id !== thread.thread_id) return NONE;
    const at = thread.messages.findIndex((m) => m.id === event.question.message_id);
    if (at < 0) return REREAD;
    const message = thread.messages[at]!;
    const next = withQuestion(message, event.question);
    if (next === message) return NONE;
    const root = thread.messages.find((m) => m.id === thread.thread_id);
    const was = [...(message.questions ?? []), ...(message.actions ?? [])].find((x) => x.key === event.question.key);
    if (root && root.subject_question !== null && JSON.stringify(was?.superseded_by ?? null) !== JSON.stringify(event.question.superseded_by ?? null)) return REREAD;
    const messages = [...thread.messages];
    messages[at] = next;
    return { kind: 'applied', model: { ...model, thread: { ...thread, messages }, applied: withApplied(model, `${message.id}/${event.question.key}`, event.seq) } };
  }
  if (event.kind === 'annotation') {
    const record = event.annotation;
    if (record.thread_id === thread.thread_id && record.sent_reply_id) {
      if (thread.messages.some((m) => m.id === record.sent_reply_id)) return REREAD;
      if (event.seq <= model.cursor || model.applied?.[`ann:${event.id}`] !== undefined) return NONE;
      const reply = record.sent_reply_id;
      return { kind: 'applied', model: { ...model, sentWith: { ...model.sentWith, [reply]: (model.sentWith?.[reply] ?? 0) + 1 }, applied: withApplied(model, `ann:${event.id}`, event.seq) } };
    }
    return NONE;
  }
  switch (event.kind) {
    case 'card':
    case 'initiative':
    case 'steps':
    case 'thread_pull':
    case 'scheduled':
      return NONE;
    // A thread's swarm (swarm/): the read carries it, so the thread is read again.
    case 'swarm':
      return event.quiet ? NONE : REREAD;
    case 'project':
      return REREAD;
    default: {
      const unknown: never = event;
      void unknown;
      return REREAD;
    }
  }
}

function keepSaved(held: HeldThread, read: ThreadModel): HeldThread {
  const marks = Object.entries(held.saved ?? {});
  if (marks.length === 0) return read;
  const heldById = new Map(held.thread.messages.map((m) => [m.id, m] as const));
  const still: Record<string, number> = {};
  const messages = read.thread.messages.map((m) => {
    let out = m;
    for (const [mark, revision] of marks) {
      const [messageId, key] = mark.split('/');
      if (messageId !== m.id) continue;
      const fresh = [...(m.questions ?? []), ...(m.actions ?? [])].find((q) => q.key === key);
      if (fresh && fresh.revision >= revision) continue;
      const mine = [...(heldById.get(m.id)?.questions ?? []), ...(heldById.get(m.id)?.actions ?? [])].find((q) => q.key === key);
      if (!mine) continue;
      still[mark] = revision;
      out = withQuestion(out, mine);
    }
    return out;
  });
  return { ...read, thread: { ...read.thread, messages }, ...(Object.keys(still).length > 0 ? { saved: still } : {}) };
}

export function reconcileRead(held: HeldThread | undefined, fresh: ThreadModel): HeldThread {
  if (!held || held.thread.thread_id !== fresh.thread.thread_id) return fresh;
  const read = keepSaved(held, fresh);
  const applied = held.applied;
  if (!applied) return read;
  const newer = Object.entries(applied).filter(([, seq]) => seq > read.cursor);
  if (newer.length === 0) return read;
  const keep = new Map(newer);
  const heldById = new Map(held.thread.messages.map((m) => [m.id, m] as const));
  const readIds = new Set(read.thread.messages.map((m) => m.id));
  let messages = read.thread.messages.flatMap((m) => {
    const mine = heldById.get(m.id);
    if (!mine) return keep.has(m.id) ? [] : [m];
    // Keep the stream's newer words but take the read's questions. Adding
    // absent keys as undefined would defeat the cache's structural sharing
    // and redraw the very same message when this late read arrives.
    let out = keep.has(m.id) ? mine : m;
    if (out.questions !== m.questions || out.actions !== m.actions) out = { ...out, questions: m.questions, actions: m.actions };
    for (const q of [...(mine.questions ?? []), ...(mine.actions ?? [])]) if (keep.has(`${m.id}/${q.key}`)) out = withQuestion(out, q);
    return [out];
  });
  // A message record newer than the read said which files wait, of every message of the thread.
  if (newer.some(([id]) => !id.includes('/') && !id.startsWith('ann:'))) messages = withApprovalWaits(messages, (m) => (heldById.get(m.id) ?? m).approval_waits === true);
  for (const m of held.thread.messages) if (!readIds.has(m.id) && keep.has(m.id)) messages = [...messages, m];
  const root = keep.has(read.thread.thread_id) ? { resolved_at: held.thread.resolved_at, thread_name: held.thread.thread_name, archive_seq: held.thread.archive_seq } : {};
  return { ...read, thread: { ...read.thread, ...root, messages }, applied: Object.fromEntries(newer), ...(held.sentWith ? { sentWith: held.sentWith } : {}) };
}
