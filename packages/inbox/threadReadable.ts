/**
 * An opened thread is read by its pane, and by the window around the pane, where one field it cannot read would take
 * the whole page down. Such a field reads as absent; what reads well stays the same object.
 */
import type { InboxAnnotationRecord, InboxAttachment, InboxAttachmentState } from '@plannotator/core/inbox-attachments';
import type { InboxAuthor, InboxDecision, InboxMessage, InboxMessageWire, InboxQuestion, InboxQuestionState, InboxStepsWire, InboxThread } from '@plannotator/core/inbox-types';
import { INBOX_STEP_STATUSES, readInboxQuestionKind } from '@plannotator/core/inbox-types';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import { QUESTION_ANSWER_FIELDS } from '@plannotator/core/question-block';
import type { ThreadModel } from '@plannotator/core/inbox-wire-models';
import type { AttachmentsModel, InboxEvent } from './api';
import { object, readableRow } from './listReadable';
import { always, byKey, flag, list, needed, nullable, number, oneOf, orNull, record, text, type Read } from './readable';

type Of<T, K extends keyof T> = NonNullable<T[K]>;
type Message<K extends keyof InboxMessageWire> = Of<InboxMessageWire, K>;
type Launch = Message<'launch'>;
type Agent = Extract<InboxAuthor, { kind: 'agent' }>;

const EPOCH = new Date(0).toISOString();
const NOBODY: Agent = { kind: 'agent', host: null, session: null, name: null };
const words = nullable(text);
const line = always(text, '');
const time = always(text, EPOCH);
const count = always(number, 0);
const texts = list<string>(text);
const some = always(texts, []);

const agent = record<Agent>({
  kind: always(text, 'agent'), host: words, session: words, name: words, machine: text, machine_name: text, machine_project: text,
  subagent: record<NonNullable<Agent['subagent']>>({ id: needed(text), name: line }),
});
const author: Read<InboxAuthor> = (value) => (object(value)?.kind === 'person' ? (value as InboxAuthor) : agent(value));

const repo = record<NonNullable<InboxThread['project']['repo']>>({ display: needed(text), host: words });
const lineBy = record<NonNullable<InboxThread['priority_by']>['by']>({ host: text, session: text, name: text, computer: text, paired: flag, terminal: flag });
const reaction = record<Message<'ack_reaction'>>({ emoji: needed(text), label: text, skill: text });
const delivery = record<Message<'delivery'>>({ state: always(text, 'delivered'), read_by: orNull(text), host: needed(text), session: needed(text), at: time, into_turn: flag, together: number });
const cloudWake = record<Message<'cloud_wake'>>({ state: needed(text), name: line, preset: text, at: time, run_url: text, next_at: text, status: number, words: text, starts: flag, uploads: flag, heard_at: text, silent: flag, stopped: flag, note: text, session: text, computer: text });
const prototype = record<Of<InboxQuestion, 'prototype'>>({ target: needed(text), label: text });

const attachmentRules = {
  id: needed(text), path: line, named_path: words, name: line, kind: always(text, 'file' as InboxAttachment['kind']), diagram_id: text, diagram_file_id: text, sent_sha256: line, size: count, sent_at: time, sent_mtime: time,
  media_type: text, width: number, height: number, duration_ms: number, needs_approval: flag,
} as const;
const attachment = record<InboxAttachment>(attachmentRules);
const file = record<InboxAttachmentState>({
  ...attachmentRules, message_id: line, ref: text, captured: text, captured_at: text,
  current: nullable(record<Of<InboxAttachmentState, 'current'>>({ sha256: needed(text), size: count, mtime: time })),
  changed_since_sent: always(flag, false),
  unavailable: nullable(record<{ code: 'attachment_missing' | 'attachment_changed_type'; message: string }>({ code: needed(text), message: line }) as Read<Of<InboxAttachmentState, 'unavailable'>>),
  approval: text, approval_set_aside: flag,
});

type Answer = Of<InboxQuestion, 'answer'>;
const KINDS = ['single', 'multi', 'text'] as const;
const answerOf = record<Answer>({
  v: always((value) => (value === 1 ? 1 : undefined), 1), key: line, kind: always(oneOf(...KINDS), 'text'), prompt: line, selected: always(list<string>((value) => (value === '' ? undefined : text(value))), []), other: text, text, note: text, skipped: flag, by_reply: flag, sourceLine: number, unread: list(text),
  images: list(record<NonNullable<Answer['images']>[number]>({ path: needed(text), name: line, kind: text })),
});
/** What of it does not read is named in `unread`, so a save leaves the stored one alone. */
const answer: Read<Answer> = (value) => {
  const lost = new Set<string>();
  const read = answerOf(value, (field) => lost.add(field));
  const unread = QUESTION_ANSWER_FIELDS.filter((field) => lost.has(field));
  if (!read || unread.length === 0) return read;
  // Half of what is ticked says less than none: the next save would write it over the rest.
  return { ...read, ...(lost.has('selected') ? { selected: [] } : {}), unread };
};

type Scenarios = Of<InboxQuestion, 'scenarios'>;
type Looks = Of<InboxQuestion, 'looks'>[number];
type StandIn = Of<InboxQuestion, 'stand_in'>;
type DontAsk = Of<InboxQuestion, 'dont_ask'>;
type ActionResult = Of<InboxQuestion, 'action_result'>;
const questionOf = record<InboxQuestion>({
  key: needed(text), position: count, kind: always(text, 'text'), prompt: line, context: words,
  choices: always(list(record<InboxQuestion['choices'][number]>({
    label: needed(text), description: words, recommended: always(flag, false), settled: always(flag, false),
    image: record<Of<InboxQuestion['choices'][number], 'image'>>({ alt: line, src: needed(text) }), pros: texts, cons: texts, prototype, stands_for: text,
  })), []),
  recommendation: words, suggested_text: words, stopped: words, holds_up: some, asked_by_agent_id: words, orphaned: always(flag, false),
  state: always(text, 'open'),
  answer: nullable(answer), revision: count, sent_revision: count,
  picked_by: nullable(record<Of<InboxQuestion, 'picked_by'>>({ id: line, name: words })), picked_at: words, sent_reply_id: words, message_id: line,
  superseded_by: nullable(record<Of<InboxQuestion, 'superseded_by'>>({ message_id: needed(text), key: words, reason: text })),
  answered_in_reply: orNull(record<Of<InboxQuestion, 'answered_in_reply'>>({ reply_id: needed(text), quote: line, message_id: line, at: time })),
  set_aside_at: orNull(text),
  action: orNull(record<Of<InboxQuestion, 'action'>>({ where: words, where_url: words, run: words, watching: words })),
  action_result: orNull(record<ActionResult>({
    outcome: needed(text), note: words, at: time, by: always(text, 'person'), message_id: orNull(text), staged: flag,
    person: orNull(record<Of<ActionResult, 'person'>>({ outcome: needed(text), note: words, at: time })),
  })),
  attachment: orNull(record<Of<InboxQuestion, 'attachment'>>({ id: needed(text), name: line, key: needed(text) })),
  dont_ask: orNull(record<DontAsk>({ at: time, reply_id: words, rule: nullable(record<Of<DontAsk, 'rule'>>({ text: needed(text), by: always(text, 'agent'), at: time, slots: always(list<Of<DontAsk, 'rule'>['slots'][number]>(text), []) })) })),
  stand_in: orNull(record<StandIn>({
    question: line, thread_id: needed(text), machine: text,
    passed: orNull(record<Of<StandIn, 'passed'>>({ revision: count, at: time, reply: text, held: text, skip: flag, seen: flag })),
    settled: orNull(record<Of<StandIn, 'settled'>>({ state: needed(text), by: text, at: time, closed_by: text, reason: text })),
  })),
  stakes: text, shows: record<Of<InboxQuestion, 'shows'>>({ kind: needed(text), label: line, src: needed(text) }),
  looks: list(record<Looks>({ kind: needed(text), label: line, src: needed(text), why: text, at: number })),
  why: text, reversible: record<Of<InboxQuestion, 'reversible'>>({ value: needed(flag), why: words }), goal: text, assumes: texts, prototype, stands_for: text,
  scenarios: record<Scenarios>({
    columns: needed(list(record<Scenarios['columns'][number]>({ choice: needed(text), header: line }))),
    rows: needed(list(record<Scenarios['rows'][number]>({ situation: line, cells: always(list(record<Scenarios['rows'][number]['cells'][number]>({ verdict: line, detail: text })), []) }))),
  }),
});

/**
 * No field that cannot be read closes a card: the person can always answer. An answer of which nothing reads is there
 * all the same, all of it `unread`.
 */
export function readableQuestion(value: unknown): InboxQuestion | undefined {
  const bad = new Set<keyof InboxQuestion>();
  let read = questionOf(value, (field) => bad.add(field));
  if (!read) return undefined;
  // A kind a newer Inbox writes stays as it is; its answer, when there is one, says how to take another.
  if (bad.has('kind') || !read.kind || (read.answer && readInboxQuestionKind(read.kind) === 'unknown')) read = { ...read, kind: read.answer?.kind ?? (read.choices.length > 0 ? 'single' : 'text') };
  const { kind, key, prompt } = read;
  const said = object(value)!.answer;
  if (!read.answer && kind !== 'action' && (said != null || object(value)!.state === 'picked')) read = { ...read, answer: { v: 1, key, kind: kind as Answer['kind'], prompt, selected: [], unread: QUESTION_ANSWER_FIELDS } };
  if (read.answer && (KINDS as readonly string[]).includes(kind) && (read.answer.key !== key || read.answer.kind !== kind)) read = { ...read, answer: { ...read.answer, key, kind: kind as Answer['kind'] } };
  if (read.answer && bad.has('revision')) read = { ...read, answer: { ...read.answer, unread: [...(read.answer.unread ?? []), 'revision'] } };
  if (bad.has('state') || !read.state) read = { ...read, state: stateOf(read) };
  return read;
}
const keyed = (one: unknown) => /^[qa]-/.test(String(object(one)?.key));

/** The state the rest of the record says, where its own cannot be read. */
function stateOf(q: InboxQuestion): InboxQuestionState {
  if (q.superseded_by) return 'superseded';
  if (q.set_aside_at) return 'closed';
  if (q.answered_in_reply) return 'answered_in_reply';
  if (q.kind === 'action') return q.action_result ? (q.sent_reply_id ? 'sent' : 'picked') : 'open';
  if (!q.answer) return 'open';
  return q.sent_reply_id || (q.sent_revision > 0 && q.sent_revision === q.revision) ? 'sent' : 'picked';
}

const guideSource = record<Of<Message<'guide'>, 'source'>>({
  kind: needed(text), repo: text, branch: text, base: text, git_ref: text, head_sha: text,
  pr: record<Of<Of<Message<'guide'>, 'source'>, 'pr'>>({ url: needed(text), number, platform: text }),
});

const launchClone = record<Of<Launch, 'clone'>>({ url: line, host: line, slug: line, branch: text, state: needed(text), error: text, error_text: text, renamed_from: text, brings: texts, ended_at: text });
const launch = record<Launch>({
  limit_pause: record<Of<Launch, 'limit_pause'>>({
    retries: number, manual: flag, session: line, items: always(list(record<Of<Launch, 'limit_pause'>['items'][number]>({ id: needed(text), at: time })), []), phase: needed(text), model: text, sent_at: text, login: text, wave: text, by: text,
    window: orNull(text), id: line, host: needed(text), since: time, resets_at: words,
  }),
  limit_resumed: record<Of<Launch, 'limit_resumed'>>({ item: text, retries: number, at: time, wave: line, by: text, login: words, id: line, host: needed(text) }),
  id: needed(text), agent: needed(text), session_ref: words, session: text, folder: line, also_folders: texts, scratch: always(flag, false), scratch_inode: text, made_folder: flag, made_inode: text, clone: launchClone, started_at: time,
  full_permissions: flag, skip_rm_prompts: flag, own_mode: flag, bypass_available: flag, model: text, effort: text, inner: record<Of<Launch, 'inner'>>({ provider: line, model: line, agent: line }), primary_agent: text, adopted_session: text,
  error: orNull(record<Of<Launch, 'error'>>({ code: needed(text), text: line, at: time })), stopped_by_person_at: text, stopped_by_coordinator_at: text, stopped_by_command: flag, held_reply: text, deleted_at: text, ending_at: text, stop_failed: flag,
  from: record<Of<Launch, 'from'>>({ machine: needed(text), name: line }),
  rex: record<Of<Launch, 'rex'>>({ line: text, unavailable: flag, why: text, refused: flag, session: text, block: text, place: text }),
  t3: record<Of<Launch, 't3'>>({ unavailable: flag, refused: flag, why: text, declined: text, declined_effort: text, worktree: text }),
  boat: flag, lost_sessions: texts, boat_branch: text, boat_from: record<Of<Launch, 'boat_from'>>({ commit: line, says: line }),
  orca: record<Of<Launch, 'orca'>>({ unavailable: flag, refused: flag, missing: flag, workspace: text }),
});

/** One shape for a value that is one of several, each with text and no more. */
const oneShape = <T>(fields: Record<string, unknown>) => record(fields as never) as unknown as Read<T>;
type Tag = Message<'tags'>[number];
type Ack = Message<'ack'>;
type Plan = Message<'plan_result'>;
type PageAction = Message<'page_actions'>['actions'][number];

const messageFields = record<InboxMessageWire>({
  questions: list(readableQuestion), actions: list(readableQuestion), seq: number, sent_annotations: number,
  id: needed(text), project_id: line, thread_id: line, reply_to: words, author: always(author, NOBODY), subject: words, body: line, created_at: time, resolved_at: words,
  moved_to: orNull(record<Message<'moved_to'>>({ thread_id: needed(text), subject: words, open: flag, name: orNull(text) })),
  removed: orNull(list(record<Message<'removed'>[number]>({ host: words, session: needed(text), name: orNull(text), at: time, by: lineBy, after: line }))),
  look: record<Message<'look'>>({ word: needed(text), name: words }),
  looked: orNull(record<Message<'looked'>>({ at: needed(text), ship: flag, note_id: orNull(text) })),
  look_seen: orNull(record<Message<'look_seen'>>({ at: needed(text) })),
  approvals: orNull(byKey(record<Message<'approvals'>[string]>({
    commits: texts, pulls: texts, screens: texts, replaces: texts,
    out: orNull(record<Of<Message<'approvals'>[string], 'out'>>({ at: needed(text), why: line })), told: orNull(record<Of<Message<'approvals'>[string], 'told'>>({ at: needed(text), quote: text })),
  }))),
  agent_names: orNull(list(record<NonNullable<Message<'agent_names'>>[number]>({ session: needed(text), name: needed(text), was: texts }))),
  moves: orNull(list(record<Message<'moves'>[number]>({ host: words, session: needed(text), name: orNull(text), to: needed(text), computer: text, at: time, after: line, branch: line, uncommitted: count, commits: number, aside: orNull(text) }))),
  idempotency_key: words, thread_name: orNull(text), person_seen_seq: orNull(number), person_read_seq: orNull(number), person_read_at: orNull(text), person_seen_before_read: orNull(number), set_aside: texts,
  ship_note: record<Message<'ship_note'>>({ ship: needed(text), kind: needed(text) }),
  ship_it: orNull(record<Message<'ship_it'>>({
    at: time, agent: needed(record<Message<'ship_it'>['agent']>({ host: words, session: words })), instruction_id: line,
    stuck: orNull(record<Of<Message<'ship_it'>, 'stuck'>>({ at: time, text: line })), shipped: orNull(record<Of<Message<'ship_it'>, 'shipped'>>({ at: time, text: line })),
  })),
  coordinator_note: record<Message<'coordinator_note'>>({ coordinator: needed(text), name: line, host: words, kind: needed(text), why: text, agent: flag }),
  coordinator_guest: flag, routed_by: record<Message<'routed_by'>>({ why: line, placed: always(flag, false) }), moved_note: orNull(record<Message<'moved_note'>>({ thread_id: needed(text), questions: some })),
  ghost_of: text, reopened: texts, reopen_held_at: text, not_marked: texts, ack_of: text, ack_reaction: reaction, reask: texts, tidy: record<Message<'tidy'>>({ id: needed(text), wake: always(flag, false) }),
  agent_checked_seq: orNull(number), agent_checked_at: orNull(text), agent_checked_by: orNull(text),
  attachments: list(attachment), inline_images: list(record<Message<'inline_images'>[number]>({ ...attachmentRules, ref: needed(text), captured: text, captured_at: text })),
  film_sizes: list(record<Message<'film_sizes'>[number]>({ ref: needed(text), width: needed(number), height: needed(number) })), approval_waits: flag, no_turn: texts, stuck: texts,
  recipient_tag: record<Message<'recipient_tag'>>({ host: words, session: needed(text), label: line }),
  combine_left: record<Message<'combine_left'>>({ open: list(record<Of<Message<'combine_left'>, 'open'>[number]>({ machine: line, subject: line })), files: texts }),
  live_sites: list(record<Message<'live_sites'>[number]>({ id: needed(text), url: needed(text), opened_by: always(text, 'agent'), opened_at: time, web: flag, framed: flag })),
  picture_it: record<Message<'picture_it'>>({ attachment_id: needed(text), title: line }),
  delivery: orNull(delivery), taken_back_at: orNull(text), read_by_agent: orNull(record<Message<'read_by_agent'>>({ session: words, at: needed(text) })), cloud_wake: orNull(cloudWake), t3_wait: orNull(text), t3_queued: orNull(flag), t3_removed: orNull(flag),
  deliver_now_at: orNull(text), deliver_now_by: orNull(text), wait_started_at: orNull(text), sent_again_to: orNull(text),
  passed_on: flag, read_to: text, turn_error: flag, machine_note: flag, launch_note: flag, swarm_plan: flag,
  plan_result: record<Plan>({ message_id: needed(text), outcome: needed(text), version: count, comments: count, checklist: flag, decisions: list(record<Of<Plan, 'decisions'>[number]>({ key: count, title: line, from: line, to: line })), at: time }),
  guide: orNull(record<Message<'guide'>>({ sha256: needed(text), input_sha256: line, bytes: count, title: line, sections: count, files: count, additions: count, deletions: count, review: flag, chapters: texts, walkthrough: flag, source: guideSource })),
  guide_reviewed: orNull(list<boolean>(flag)), guide_viewed: orNull(texts),
  review_verdict: record<Message<'review_verdict'>>({ of: needed(text), verdict: needed(text), comments: count }),
  attachment_verdict: record<Message<'attachment_verdict'>>({ attachment_id: needed(text), sha256: line, verdict: needed(text), comments: count }),
  review_comments_of: texts, quote: record<Message<'quote'>>({ of: line, words: text }), goal_key: text,
  to: orNull(record<Message<'to'>>({ host: needed(text), session: needed(text), machine: text })), base_path: orNull(text),
  from_project: orNull(record<Message<'from_project'>>({ name: needed(text), root: line, repo: orNull(repo) })), wakes: flag, supersedes: texts, done: texts,
  answered_in_reply: list(record<Message<'answered_in_reply'>[number]>({ question: needed(text), reply: text, quote: text })), action_report: texts, run_note: flag, subject_question: orNull(text),
  started_by_person: flag, board_request: flag, decision_ask: flag, rows_ask: flag,
  viewing: record<Message<'viewing'>>({ name: needed(text), message_id: line, time: text, page: text, as_sent: flag }),
  sketch: record<Message<'sketch'>>({ kind: needed(text), rev: count, things: some, reading: line }), own_words: text,
  sent_from: oneShape<Message<'sent_from'>>({ kind: needed(text), name: always(text, undefined as never), via: text }),
  launch, started: list(record<Of<InboxMessageWire, 'started'>[number]>({ label: line, host: words, session: needed(text), has: flag, kept: flag })), started_with: record<Message<'started_with'>>({ reply: needed(text), label: line, id: text, own: flag, no_swarm: oneOf('too_few_agents', 'failed') }), start_run: orNull(((value: unknown) => (value && typeof value === 'object' && typeof (value as { state?: unknown }).state === 'string' ? value : undefined)) as Read<NonNullable<Message<'start_run'>>>),
  scheduled_run: record<Message<'scheduled_run'>>({
    scheduled_id: needed(text), name: line, run: number, due_at: time, by: always(text, 'schedule'), late: flag, missed_before: number, failed: text,
    skipped: record<Of<Message<'scheduled_run'>, 'skipped'>>({ count, from: time, to: time, reason: needed(text) }),
  }),
  scheduled_change: record<Message<'scheduled_change'>>({ scheduled_id: needed(text), name: line, op: needed(text), fields: list<Of<Message<'scheduled_change'>, 'fields'>[number]>(text), turned_off: flag }),
  super_event: record<Message<'super_event'>>({
    super_id: needed(text), source: needed(text), toolkit: text, toolkit_name: text, key: line, url: text, count: number, digest: flag, name: text, icon: text, grouping: text, curated_reason: text,
    brought: record<Of<Message<'super_event'>, 'brought'>>({ by: needed(record<Of<Message<'super_event'>, 'brought'>['by']>({ session: text, agent: line, name: line })), why: line, at: time }),
  }),
  named_by: oneShape<Message<'named_by'>>({ kind: needed(text), host: text, session: text, message_id: text, at: time }),
  reply_thread: text, thread_naming: oneShape<Message<'thread_naming'>>({ status: needed(text), name: text, code: text, reason: text }), alert_held_until: text, alerted: record<Message<'alerted'>>({ at: time, seq: count }),
  ack: orNull(record<Ack>({
    label: line, at: needed(text), reaction: orNull(reaction), read_seq: nullable(number), standalone: flag, made_read: flag, settled_seq: orNull(number), settled_at: orNull(text), note_id: orNull(text), not_sent: orNull(text), seen_at: orNull(text),
    delivered_at: orNull(text), note_at: orNull(text), deliver_now_at: orNull(text), deliver_now_by: orNull(text), wait_started_at: orNull(text), delivered_into_turn: orNull(flag),
  })),
  tags: list(record<Tag>({
    host: words, session: needed(text), name: orNull(text), label: orNull(text), wakes: always(flag, false), delivery: orNull(delivery), deliver_now_at: orNull(text), deliver_now_by: orNull(text), wait_started_at: orNull(text), read_at: orNull(text),
    joined: flag, handed_away: flag, ended: flag, machine: text, machine_project: text, cloud_wake: orNull(cloudWake), t3_queued: orNull(flag), t3_removed: orNull(flag),
  })),
  handoff: orNull(record<Message<'handoff'>>({
    from: nullable(record<Of<Message<'handoff'>, 'from'>>({ host: words, session: needed(text) })), as: record<Of<Message<'handoff'>, 'as'>>({ host: words, session: needed(text) }), label: orNull(text), at: time, settled_at: orNull(text), undone_at: orNull(text),
  })),
  took_over: flag, review_live: record<Message<'review_live'>>({ key: needed(text), title: line }),
  review_anchor: record<Message<'review_anchor'>>({ file: needed(text), side: always(text, 'new'), line_start: count, line_end: count, code: some, context_before: texts, context_after: texts, head: orNull(text) }),
  review_batch: record<Message<'review_batch'>>({ id: needed(text), lead: always(flag, false) }), review_resolved: orNull(record<Message<'review_resolved'>>({ at: needed(text) })),
  skill_reaction: record<Message<'skill_reaction'>>({ emoji: needed(text), skill: needed(text) }), for_subagent: record<Message<'for_subagent'>>({ id: needed(text), name: line }),
  page_actions: record<Message<'page_actions'>>({
    actions: needed(list(record<PageAction>({ v: always((value) => (value === 1 ? 1 : undefined), 1), id: line, action: needed(text), value: orNull((value) => value as Of<PageAction, 'value'>), label: line, gesture: always(text, 'click'), at: time, block: number }))),
    settled_at: text,
  }),
  nudge: record<Message<'nudge'>>({ quiet_from: needed(text), from: text }),
});

type Swarm = Of<InboxThread, 'swarm'>;
const threadOf = record<InboxThread>({
  thread_id: line, repos_pending: flag,
  project: always(
    record<InboxThread['project']>({ id: line, key: line, name: line, root: line, created_at: time, display_name: text, merged_into: text, separated_from: text, hidden: flag, repo: orNull(repo), repo_known: flag, root_shown: text }),
    { id: '', key: '', name: '', root: '', created_at: EPOCH },
  ),
  subject: words, thread_name: words, resolved_at: words, agent_opens: flag,
  swarm: record<Swarm>({
    on: always(flag, false), ghost_id: words, ghost_unread: number,
    members: always(list(record<Swarm['members'][number]>({
      session: needed(text), host: words, name: line, was: texts, machine_name: orNull(text), for: orNull(text), joined: always(flag, false), not_started: flag, state: orNull(text), open_asks: number, doing: orNull(record<Of<Swarm['members'][number], 'doing'>>({ text: needed(text), at: time })),
    })), []),
    plan: orNull(record<Of<Swarm, 'plan'>>({ summary: orNull(text), parts: needed(list(record<Of<Swarm, 'plan'>['parts'][number]>({ who: line, does: line, for: orNull(text), by: line, at: time }))), message_id: needed(text), at: time })),
  }),
  archive_seq: orNull(number), pull_theirs: flag, review_started: flag, pull_keys: texts, priority_by: record<Of<InboxThread, 'priority_by'>>({ at: time, by: always(lineBy, {}) }),
  message_window: record<Of<InboxThread, 'message_window'>>({ start: needed(number), total: needed(number), gap: text }), coordinator_chat: flag, messages: needed(list(messageOf as Read<InboxMessageWire>)),
});

/** The read with every field the window draws from; null when none of its messages can be read, which is no thread. */
export function readableThread(threadId: string, model: ThreadModel): ThreadModel | null {
  const said = object(model)?.thread as InboxThread | undefined;
  let thread = threadOf(said);
  if (!thread || (thread.messages.length === 0 && said!.messages.length > 0)) return null;
  if (!thread.thread_id.startsWith('msg_')) thread = { ...thread, thread_id: threadId };
  // A row that names no thread is this one's: what waits in it holds a Send back.
  const saidRow = object(model.row);
  const row = model.row && readableRow(saidRow && !text(saidRow.thread_id) ? { ...model.row, thread_id: threadId } : model.row);
  return thread === said && row === model.row ? model : { ...model, thread, ...(row === model.row ? {} : { row }) };
}

/** A question whose record names no key, or none at all: found by its place in the message, which says the rest. */
function messageOf(value: unknown): InboxMessageWire | undefined {
  const read = messageFields(value);
  const said = object(value)?.questions;
  if (read?.author.kind !== 'agent' || !read.body.includes(':::question') || (Array.isArray(said) && said.length > 0 && said.every(keyed))) return read;
  const known = new Map((read.questions ?? []).filter(keyed).map((one) => [one.key, one]));
  const asked = parseInboxQuestionBlocks(read.body);
  const missing = asked.filter(({ key }) => !known.has(key));
  if (missing.length === 0) return read;
  const nameless = (Array.isArray(said) ? said : []).filter((one) => !keyed(one));
  for (const { key, kind, prompt, parsed } of missing) {
    const at = nameless.length === missing.length ? nameless[missing.findIndex((one) => one.key === key)] : nameless.find((one) => object(one)?.prompt === prompt);
    // With no record at all, whether it was answered is unknown too.
    const one = readableQuestion({ ...(object(at) ?? { state: 'open', answer: false, choices: parsed.choices }), key, kind, prompt, position: asked.findIndex((q) => q.key === key), message_id: read.id });
    if (one) known.set(key, one);
  }
  const first = asked.flatMap(({ key }) => known.get(key) ?? []);
  return { ...read, questions: [...first, ...[...known.values()].filter((one) => !first.includes(one))] };
}

/** A write's answer: the questions it changed. */
export const readableQuestions = (value: unknown): InboxQuestion[] => list(readableQuestion)(value) ?? [];

/** A decision's question, as its thread reads it. */
export const readableDecisions = (value: InboxDecision[]): InboxDecision[] =>
  list<InboxDecision>((one) => {
    const said = object(one);
    const question = readableQuestion(said?.question);
    return !question ? undefined : question === said!.question ? (one as InboxDecision) : { ...(one as InboxDecision), question };
  })(value) ?? [];

/** The marks of a comment whose fields this window cannot read: as the Inbox wrote each, and as it is drawn. */
const unreadMarks = new Map<string, Record<string, { said: unknown; shown: unknown }>>();
const MARKS = { text, originalText: text, author: text, source: text, type: text, blockId: text, images: list(record<{ path: string; name: string }>({ path: needed(text), name: line })), mentions: texts, filePath: text, suggestedCode: text, originalCode: text, conventionalLabel: text } as const;

function marksOf(id: string, said: Record<string, unknown>): Record<string, unknown> {
  const lost: Record<string, { said: unknown; shown: unknown }> = {};
  const next = { ...said };
  for (const [field, read] of Object.entries(MARKS)) {
    const one = said[field] == null ? said[field] : read(said[field]);
    if (one === said[field]) continue;
    lost[field] = { said: said[field], shown: one };
    if (one === undefined) delete next[field];
    else next[field] = one;
  }
  if (Object.keys(lost).length > 0) unreadMarks.set(id, lost);
  else {
    unreadMarks.delete(id);
    if (typeof said.id === 'string') return said;
  }
  return { originalText: '', ...next, id };
}

/** A comment as it is saved: a field this window could not read goes back as it was, unless the person changed it. */
export function withUnreadMarks<T extends object>(annotation: T): T {
  const lost = unreadMarks.get((annotation as { id?: string }).id ?? '');
  if (!lost) return annotation;
  const now = annotation as Record<string, unknown>;
  const kept = Object.entries(lost).filter(([field, { shown }]) => JSON.stringify(now[field] ?? '') === JSON.stringify(shown ?? ''));
  return { ...annotation, ...Object.fromEntries(kept.map(([field, { said }]) => [field, said])) };
}

const commentOf = record<InboxAnnotationRecord>({
  id: needed(text), project_id: line, thread_id: line, message_id: line, attachment_id: line, path: line, version: line,
  guide: record<Of<InboxAnnotationRecord, 'guide'>>({ title: line, file: line, side: always(text, 'new'), line_start: count, line_end: count, scope: text }),
  message: record<Of<InboxAnnotationRecord, 'message'>>({ at: line }), live: record<Of<InboxAnnotationRecord, 'live'>>({ site_id: needed(text), url: line, page_url: words, opened_by: text }),
  annotation: needed((value) => object(value) ?? undefined), created_at: time, updated_at: time, removed_at: words, sent_reply_id: words, current_sha256: text,
});

function comment(value: unknown): InboxAnnotationRecord | undefined {
  const read = commentOf(value);
  if (!read) return undefined;
  const annotation = marksOf(read.id, read.annotation);
  return annotation === read.annotation ? read : { ...read, annotation };
}

/** A thread's files and the person's comments on them. */
export function readableFiles(model: AttachmentsModel): AttachmentsModel {
  const files = { attachments: list(file)(model.attachments) ?? [], annotations: list(comment)(model.annotations) ?? [] };
  const inline = model.inline_images && list(file)(model.inline_images);
  const earlier = model.earlier_annotations && list(comment)(model.earlier_annotations);
  if (files.attachments === model.attachments && files.annotations === model.annotations && inline === model.inline_images && earlier === model.earlier_annotations) return model;
  return { ...model, ...files, ...(inline ? { inline_images: inline } : { inline_images: undefined }), ...(earlier ? { earlier_annotations: earlier } : { earlier_annotations: undefined }) };
}

const steps = record<InboxStepsWire>({
  id: line, project_id: line, thread_id: line, agent: needed(agent), updated_at: time, checked_at: text, presence: always(text, 'idle'),
  steps: always(list(record<InboxStepsWire['steps'][number]>({ step: needed(text), status: always(oneOf(...INBOX_STEP_STATUSES), 'todo'), note: words, at: time, question: text })), []),
});
export const readableSteps = (value: unknown): InboxStepsWire[] => list(steps as Read<InboxStepsWire>)(value) ?? [];

/** A live record of a thread; null when it cannot be placed, and its thread is read again. */
export function readableEvent(event: InboxEvent): InboxEvent | null {
  if (event.kind === 'message') {
    const message = messageFields(event.message) as InboxMessage | undefined;
    return !message ? null : message === event.message ? event : { ...event, message };
  }
  if (event.kind === 'question') {
    const question = readableQuestion(event.question);
    return !question ? null : question === event.question ? event : { ...event, question };
  }
  if (event.kind === 'annotation') {
    const annotation = comment(event.annotation);
    return !annotation ? null : annotation === event.annotation ? event : { ...event, annotation };
  }
  return event;
}
