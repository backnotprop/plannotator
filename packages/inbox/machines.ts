/**
 * Linked machines in the window (docs/agent-guides/inbox-machines.md): what
 * the list, the sidebar, a thread and Settings → Machines say about the other
 * machines this Inbox shows. Every Inbox is equal; "this machine" is only the
 * one whose window this is. Nothing here draws anything while no machine is
 * linked: every label, line and filter needs a linked machine. Pure.
 */

import { inboxGroupWaitsOnPerson, type InboxLinkedMark, type InboxListRow, type InboxListSection, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { cutAtWord, plainLabel } from '@plannotator/core/inbox-folding';
import { shortTime } from './format';
import type { MachineView, OutboxView } from './api';
import { projectMachineLabels, windowProjectNames } from './projectLabels';
import { QUESTION_CHANGED_WORDS, questionChanged } from './decisions/questionChanged';
import { SHEET_COMMENT_TOO_OLD } from './commentSaves';

export interface MachinesModel {
  /** This Inbox's own id, or null (an Inbox that cannot link). */
  self: string | null;
  /** This machine first, then the linked ones as the server lists them. Empty while none is linked. */
  all: MachineView[];
  /** The linked machines (never this one). */
  linked: MachineView[];
  /** Each linked machine's name, by id: what a row from it carries beside its project. */
  names: ReadonlyMap<string, string>;
  /** Linked machines that cannot show their threads now (asleep, or needing an update): their rows are greyed. */
  away: ReadonlySet<string>;
}

const NONE: MachinesModel = { self: null, all: [], linked: [], names: new Map(), away: new Set() };

/** The model, from the merged list's (or the latest `machines` frame's) machines. No linked machine: the empty model. */
export function machinesModel(machines: readonly MachineView[] | null | undefined): MachinesModel {
  const list = machines ?? [];
  const self = list.find((m) => m.self) ?? null;
  const linked = list.filter((m) => !m.self);
  if (linked.length === 0) return { ...NONE, self: self?.id ?? null };
  return {
    self: self?.id ?? null,
    all: self ? [self, ...linked] : linked,
    linked,
    names: new Map(linked.map((m) => [m.id, m.name])),
    away: new Set(linked.filter(isAway).map((m) => m.id)),
  };
}

/** A machine whose threads cannot open now: asleep (offline), or too old to show them. Connecting is not away yet. */
export function isAway(machine: Pick<MachineView, 'self' | 'state'>): boolean {
  return !machine.self && (machine.state === 'offline' || machine.state === 'needs_update');
}

/** The row's machine when it is another one (null: this machine's own row, or nothing linked). */
export function rowMachine(row: Pick<InboxListRow, 'machine'>, model: MachinesModel): string | null {
  return row.machine && model.names.has(row.machine) ? row.machine : null;
}

/**
 * Whether the real Snooze is offered on a row (approval "inbox-snooze"): this machine's own row always (the caller
 * checks that this Inbox keeps snoozes), a linked machine's only when that machine's Inbox keeps them too. A snooze
 * sent to an older one would never land; `snoozeBlockedBy` is what Snooze says there instead.
 */
export function rowSnoozes(row: Pick<InboxListRow, 'machine'>, model: MachinesModel): boolean {
  const id = rowMachine(row, model);
  return id === null || model.linked.some((machine) => machine.id === id && machine.snoozes === true);
}

/**
 * Whether a mark (approval "inbox-linked-marks") is offered on a row: this machine's own row always, a linked
 * machine's only when its list says it takes that mark. One sent to an older Inbox would be refused there.
 */
export function machineTakes(row: Pick<InboxListRow, 'machine'>, model: MachinesModel, mark: InboxLinkedMark): boolean {
  const id = rowMachine(row, model);
  return id === null || model.linked.some((machine) => machine.id === id && (machine.marks ?? []).includes(mark));
}

/**
 * The line for a machine that cannot show its threads now: "MacBook asleep since 10:42 AM", or what to do when it
 * runs an older Plannotator (rule 22: "update", never "reconnecting"). Null for a machine that is there.
 */
export function awayLine(machine: Pick<MachineView, 'name' | 'state' | 'since' | 'version'>, now: Date | null = new Date()): string | null {
  // A machine this Inbox just updated is restarting, not asleep.
  const phase = (machine as Pick<MachineView, 'update'>).update?.phase;
  if (phase === 'restarting') return `${machine.name} is restarting to finish its update`;
  // Nor is one that did not come back: "asleep" says to wait.
  if (phase === 'not_back') return `${machine.name} has not come back after restarting`;
  if (machine.state === 'offline') return now ? `${machine.name} asleep since ${shortTime(machine.since, now)}` : `${machine.name} is asleep`;
  if (machine.state === 'needs_update') return `Update Plannotator on ${machine.name} to see its threads here`;
  return null;
}

/** An away machine's thread that did not open: its line, and (asleep) that it opens once that machine is back. */
export function threadAwayLine(machine: MachineView | undefined, now: Date = new Date()): string | null {
  const line = machine ? awayLine(machine, now) : null;
  if (!line) return null;
  return machine!.state === 'offline' ? `${line}. This thread opens when it is back.` : `${line}.`;
}

/** What a linked machine's update says, in the sidebar and in Settings → Machines. Null: nothing to say. */
export interface MachineNotice {
  kind: 'update' | 'by_hand' | 'too_old' | 'updating' | 'ready' | 'restarting' | 'not_back' | 'updated' | 'failed';
  /** The word in the sidebar and on the Settings button. */
  word: string;
  /** What Settings adds to the machine's line. */
  line: string;
  /** The sidebar's tooltip. */
  tip: string;
  busy: boolean;
}

export function machineNotice(machine: Pick<MachineView, 'name' | 'self' | 'update' | 'state'>): MachineNotice | null {
  const u = machine.update;
  if (machine.self || !u) return null;
  const to = u.target ?? 'the newest version';
  const name = machine.name;
  switch (u.phase) {
    case 'behind':
      if (!u.can_update && u.asked) return { kind: 'too_old', word: 'Asked', line: `${to} is out`, tip: `You asked ${u.asked.agent} on ${name} to update it.`, busy: false };
      if (!u.can_update) return { kind: 'too_old', word: 'Update', line: `${to} is out`, tip: `${name} runs an older Plannotator (${u.from}). See how to update it.`, busy: false };
      if (!u.self_update) return { kind: 'by_hand', word: 'Update', line: `${to} is out`, tip: `${name} runs an older Plannotator (${u.from}). See how to update it.`, busy: false };
      return { kind: 'update', word: 'Update', line: `${to} is out`, tip: `${name} runs an older Plannotator (${u.from}). Update it to ${to}.`, busy: false };
    case 'updating':
      return { kind: 'updating', word: 'Updating', line: `updating to ${to}`, tip: `Updating ${name} to ${to}`, busy: true };
    case 'ready':
      return { kind: 'ready', word: 'Restart', line: `${to} is installed, Inbox still on ${u.from}`, tip: `${to} is installed on ${name}. Its Inbox needs a restart.`, busy: false };
    case 'restarting':
      return { kind: 'restarting', word: 'Restarting', line: `restarting on ${to}`, tip: `${name} is restarting on ${to}`, busy: true };
    case 'not_back':
      return { kind: 'not_back', word: 'Not back', line: `has not come back after restarting`, tip: `${name} has not come back after restarting`, busy: false };
    case 'updated':
      return { kind: 'updated', word: 'Updated', line: `updated from ${u.from}`, tip: `${name} is on ${to}`, busy: false };
    case 'failed':
      return { kind: 'failed', word: 'Failed', line: `update to ${to} didn't install`, tip: `The update to ${to} didn't install on ${name}`, busy: false };
  }
}

/** Snooze on a row of a machine whose Inbox is too old to keep one: it says so instead of vanishing. */
export function snoozeBlockedBy(row: Pick<InboxListRow, 'machine'>, model: MachinesModel): MachineView | null {
  const id = rowMachine(row, model);
  if (id === null) return null;
  return model.linked.find((machine) => machine.id === id && machine.snooze_old === true && machine.snoozes !== true) ?? null;
}

/** How Settings → Machines describes a linked machine's state, in its row's second line. */
export function machineStatus(machine: MachineView, now: Date = new Date()): string {
  const version = machine.version ? ` · Plannotator ${machine.version}` : '';
  switch (machine.state) {
    case 'online':
      return `Online${version}`;
    case 'connecting':
      return 'Connecting…';
    case 'offline':
      return `Asleep · last seen ${shortTime(machine.since, now)}${version}`;
    case 'needs_update':
      return `Needs update${machine.version ? ` · runs ${machine.version}` : ''}`;
    case 'revoked':
      return 'Removed on that machine';
  }
}

/**
 * The list a filter shows: one machine's rows (`machine`), and without the rows of machines that are away when
 * the person hid them (`hideAway`). The sections stay, empty ones included, as a project filter leaves them.
 */
export function filterMachineRows(sections: readonly InboxListSection[], model: MachinesModel, machine: string | null, hideAway: boolean): InboxListSection[] {
  if (model.linked.length === 0 || (!machine && !hideAway)) return sections as InboxListSection[];
  const ownerOf = (row: InboxListRow) => row.machine ?? model.self;
  return sections.map((section) => ({
    ...section,
    threads: section.threads.filter((row) => {
      const owner = ownerOf(row);
      if (machine && owner !== machine) return false;
      return !(hideAway && owner && model.away.has(owner));
    }),
  }));
}

/** Rows waiting on the person per machine (the sidebar's Machines counts), as the Projects counts read them. */
export function machineCounts(sections: readonly InboxListSection[], model: MachinesModel): Map<string, number> {
  const counts = new Map<string, number>(model.all.map((m) => [m.id, 0]));
  for (const section of sections) {
    if (!inboxGroupWaitsOnPerson(section.id)) continue;
    for (const row of section.threads) {
      const owner = row.machine ?? model.self;
      if (owner && counts.has(owner)) counts.set(owner, counts.get(owner)! + 1);
    }
  }
  return counts;
}

type NamedProject = { id: string; root: string; name: string; display_name?: unknown; machine?: string };

/**
 * The window's one name per project (`windowProjectNames`), told apart within each machine only: the same folder
 * on two machines is not a clash of names, it is two machines. A project of another machine carries that
 * machine's name the way a clash carries its parent folder ("billing-svc · MacBook"); with `short` (Settings → Rows
 * "Computer names on projects" off) only while another project reads the same name (`projectMachineLabels`).
 * `label` false (one machine's list is shown): no machine name, as one project's list drops the project.
 */
export function machineProjectNames(
  input: Parameters<typeof windowProjectNames>[0] & { projects: readonly NamedProject[] },
  model: MachinesModel,
  label: boolean,
  short = false,
): Map<string, string> {
  if (model.linked.length === 0) return windowProjectNames(input);
  const groups = new Map<string, NamedProject[]>();
  for (const project of input.projects) {
    const owner = project.machine ?? model.self ?? '';
    groups.set(owner, [...(groups.get(owner) ?? []), project]);
  }
  return projectMachineLabels([...groups].map(([owner, projects]) => ({
    names: windowProjectNames({ ...input, projects }),
    machine: label ? model.names.get(owner) : undefined,
  })), short);
}

/** A held write's thread-scoped id: the message (`messages/<id>/…`) or the thread (`threads/<id>/…`) it is for. */
export function outboxTarget(entry: Pick<OutboxView, 'route'>): { kind: 'message' | 'thread'; id: string } | null {
  const match = /^(messages|threads)\/([^/]+)\//.exec(entry.route);
  return match ? { kind: match[1] === 'messages' ? 'message' : 'thread', id: match[2]! } : null;
}

/** Writes that carry the person's words (a reply, a re-ask, a message to the thread): the ones a thread shows waiting. */
export function outboxCarriesWords(entry: Pick<OutboxView, 'route'>): boolean {
  return /^messages\/[^/]+\/(reply|reask)$/.test(entry.route) || /^threads\/[^/]+\/message$/.test(entry.route);
}

/**
 * What a thread shows of the writes held for its machine, oldest first: the person's words still on their way, and
 * any write of the thread that did not land and was not dismissed. A delivered write shows nothing here: it is in
 * the thread itself.
 */
export function threadOutbox(entries: ReadonlyMap<string, OutboxView>, thread: { thread_id: string; messages: readonly { id: string }[] }): OutboxView[] {
  if (entries.size === 0) return [];
  const ids = new Set([thread.thread_id, ...thread.messages.map((m) => m.id)]);
  return [...entries.values()]
    .filter((entry) => {
      const target = outboxTarget(entry);
      if (entry.thread !== thread.thread_id && (!target || !ids.has(target.id))) return false;
      if (outboxPending(entry)) return outboxCarriesWords(entry);
      return entry.notice !== null && !entry.dismissed;
    })
    .sort((a, b) => a.queued_at.localeCompare(b.queued_at));
}

/** When each whole read of the outbox (the window's re-read: every waiting entry and every notice) was asked for. */
const outboxReads = new WeakMap<ReadonlyMap<string, OutboxView>, number>();
/** Marks `read` as the whole outbox, as asked for at `asked` (performance.now()); returns it. */
export function outboxRead<M extends ReadonlyMap<string, OutboxView>>(read: M, asked: number): M {
  outboxReads.set(read, asked);
  return read;
}
/** When the whole read `entries` was asked for; null for one an `outbox` frame changed since. */
export function outboxReadAskedAt(entries: ReadonlyMap<string, OutboxView>): number | null {
  return outboxReads.get(entries) ?? null;
}

/** Still on its way: never "delivered" before the other machine's Inbox answered (rule 12). */
export function outboxPending(entry: Pick<OutboxView, 'state'>): boolean {
  return entry.state === 'queued' || entry.state === 'sending';
}

/**
 * A refusal that means the message reached its agent: `agent_has_it` (a Take back too late) or `already_delivered`
 * (a Send now, a move), as an error or a held write's answer from the other computer.
 */
export function deliveredRefusal(refusal: unknown): boolean {
  const code = refusal && typeof refusal === 'object' ? (refusal as { code?: unknown }).code : null;
  return code === 'agent_has_it' || code === 'already_delivered';
}

/** An id in a refusal's words, which are written for agents: a question or action item's key, or a message's or thread's id. */
const NAMES_AN_ID = /\b(?:[qa]-\w{6,}|[a-z]{2,6}_[0-9A-Z]{20,})/;

const CLOSED_WORDS: Record<string, string> = {
  question_superseded: 'no longer applies',
  question_already_sent: 'was already answered',
  question_not_found: 'is no longer there',
  action_closed: 'no longer applies',
  action_already_sent: 'was already marked',
};

/** A refusal about a question or action item, said with its own words; null for any other refusal. */
function closedWords(entry: OutboxView, messages: readonly InboxMessageWire[] = []): string | null {
  const answer = entry.answer as { code?: unknown; key?: unknown; state?: unknown } | null;
  const code = typeof answer?.code === 'string' ? answer.code : '';
  if (!Object.hasOwn(CLOSED_WORDS, code)) return null;
  const message = messages.find((m) => m.id === outboxTarget(entry)?.id);
  const asked = [...(message?.questions ?? []), ...(message?.actions ?? [])].find((q) => q.key === answer!.key);
  const action = code.startsWith('action_') || String(answer!.key).startsWith('a-');
  const what = asked ? `“${cutAtWord(plainLabel(asked.prompt), 60)}”` : action ? 'That action item' : 'That question';
  // Done by the agent meanwhile, not replaced.
  return `${what} ${code === 'action_closed' && answer!.state === 'closed' ? 'is already done' : CLOSED_WORDS[code]}`;
}

/**
 * A held comment on a spreadsheet's cells that the other computer refused as a comment on a download: its store does
 * not know spreadsheets yet (commentSaves.ts `SHEET_COMMENT_TOO_OLD`, for a write it answered at once).
 */
export function sheetCommentRefused(entry: Pick<OutboxView, 'route' | 'answer'>): boolean {
  const answer = entry.answer && typeof entry.answer === 'object' ? (entry.answer as { code?: unknown; field?: unknown; error?: unknown }) : null;
  return entry.route === 'annotations' && answer?.code === 'annotation_not_allowed' && answer.field === 'attachment_id' && typeof answer.error === 'string' && /\.xls[xm] is offered as a download/i.test(answer.error);
}

/**
 * What a thread says about a held write: waiting ("Sending to MacBook…", "Will send when MacBook is back"), or
 * why it did not land. Null once it landed (the reply is then in the thread itself). `messages`: the thread's, so a
 * refusal about a question or action item says its own words.
 */
export function outboxLine(entry: OutboxView, machine: Pick<MachineView, 'name' | 'state'> | null, messages?: readonly InboxMessageWire[]): { tone: 'waiting' | 'failed'; text: string } | null {
  const name = machine?.name ?? 'the other machine';
  if (outboxPending(entry)) {
    // Online or still connecting: on its way. Asleep or out of date: it waits for the machine.
    if (!machine || machine.state === 'online' || machine.state === 'connecting') return { tone: 'waiting', text: `Sending to ${name}…` };
    if (machine.state === 'needs_update') return { tone: 'waiting', text: `Will send when ${name} is updated` };
    return { tone: 'waiting', text: `Will send when ${name} is back` };
  }
  if (entry.dismissed || !entry.notice) return null;
  switch (entry.notice.kind) {
    case 'refused': {
      // A question that changed meanwhile: the approved line, never the refusal's key or revision (by its code).
      // A Send whose question was already sent there meanwhile (a Send on that machine): the same line, never the key.
      if (questionChanged(entry) || (/\/reply$/.test(entry.route) && (entry.answer as { code?: unknown } | null)?.code === 'question_already_sent')) return { tone: 'failed', text: QUESTION_CHANGED_WORDS };
      // A Take back or Send now refused because the agent there already has it: it was delivered, so no failure.
      // The thread, read again, says Delivered (the owner's report, 2026-12-10: "Not delivered: The agent already has this message.").
      // Any other write refused with those codes (a move to another session) keeps its words.
      if (deliveredRefusal(entry.answer) && /^messages\/[^/]+\/(take-back|send-now)$/.test(entry.route)) return null;
      if (sheetCommentRefused(entry)) return { tone: 'failed', text: `Not delivered: ${SHEET_COMMENT_TOO_OLD}` };
      const why = entry.answer && typeof entry.answer === 'object' ? (entry.answer as { error?: unknown }).error : null;
      return { tone: 'failed', text: `Not delivered: ${closedWords(entry, messages) ?? (typeof why === 'string' && why && !NAMES_AN_ID.test(why) ? why.replace(/\.$/, '') : `${name} refused it`)}.` };
    }
    case 'not_delivered':
      return { tone: 'failed', text: `Not delivered: ${name} was unlinked before it went.` };
    case 'may_have_been_delivered':
      return { tone: 'failed', text: `May have been delivered. Check on ${name}.` };
  }
}
