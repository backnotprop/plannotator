/**
 * The project menu (design record "inbox-project-menu", approved 2026-10-14;
 * not in this repo): which projects the sidebar shows, whether "Mark all as
 * read" has anything to do, and what the batch's toast says. Pure.
 *
 * Hiding is automatic and derived: a project with no thread in the window's
 * list (every thread archived, none come back) leaves PROJECTS. Nothing is
 * stored for it, and it comes back with the next thread that puts it in the
 * list (a new message, a `reply_to` that brings a thread back, Unarchive).
 * The project the list is filtered to stays until the person leaves it.
 */

import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { ProjectFolder } from './api';
import { agentName, plural, shortAgentName } from './format';
import { MOVED_ON } from './outboxReceipt';
import { offersRowMarkRead } from './markRead';

export type ProjectAction = 'read' | 'archive';

/**
 * The projects the sidebar draws, in the server's order: those with a
 * thread in the list, and the one the list shows (`held`) even when it has
 * none. A folder from an Inbox older than `listed` is always drawn.
 */
export function shownProjects(projects: readonly ProjectFolder[], held: string | null): ProjectFolder[] {
  return projects.filter((project) => project.listed === undefined || project.listed > 0 || project.id === held);
}

/** The project has no thread in the list, but has archived ones: the list's "Everything in … is archived" state. */
export function projectAllArchived(project: ProjectFolder | null): boolean {
  return project !== null && project.listed === 0 && (project.archived ?? 0) > 0;
}

/** The projects where Mark all as read has something to do (single Mark read is offered on one of their rows). */
export function projectsWithReadable(sections: readonly InboxListSection[]): Set<string> {
  const out = new Set<string>();
  for (const section of sections) for (const row of section.threads) if (offersRowMarkRead(row)) out.add(row.project.id);
  return out;
}

export interface ProjectBatchToast {
  /** The bold first words: what happened ("Marked 3 threads read", "Archived 5 threads"). */
  lead: string;
  /** A phone's lead ("Read" replaces "Marked read": "3 threads read"). */
  phoneLead: string;
  /** The muted rest of the line: the warning or the questions closed when there are any, else the project. */
  detail?: string;
  /** A phone's detail, when the warning names an agent: what happened first, the name last ("Stopped · Pi"). */
  phoneDetail?: string;
  /** What the live region says: the whole of it, the project and when it comes back included. */
  speech: string;
  /** An agent was stopped or held up on a thread the batch took: the warning icon (no Reply: several threads). */
  icon: 'warn' | 'check' | 'archive';
  /** The whole of it shows, on more lines when it needs them. */
  wrap?: true;
}

/**
 * What a batch on these rows (as they were before it) did beyond its count, for its toast: an agent stopped or held
 * up (`warn`, the warning icon), else the questions it closed; empty `why` when neither. `said` names a cut agent
 * whole for the live region; `phoneDetail` is a phone's words for a warning that names an agent ("Stopped · Pi").
 * The project menu's toast and the list's Mark all as read (bulkWrites.ts) both read it.
 */
export function batchToastWhy(rows: readonly InboxListRow[]): { why: string; warn: boolean; said: string; phoneDetail?: string } {
  // Questions still waiting on the person in the threads taken: Mark read and the archive close them.
  const questions = rows.reduce((sum, row) => sum + row.questions.open + row.questions.picked, 0);
  const stopped = rows.filter((row) => row.questions.stopped && row.questions.open > 0);
  const holds = rows.reduce((sum, row) => sum + (row.questions.open > 0 ? row.questions.holds_up.length : 0), 0);
  let warning = '';
  // The toast cuts a long agent name (shortAgentName); the live region says it whole.
  let said = '';
  let phoneDetail: string | undefined;
  if (stopped.length === 1) {
    warning = `${shortAgentName(agentName(stopped[0]!.author))} was stopped`;
    phoneDetail = `Stopped · ${shortAgentName(agentName(stopped[0]!.author))}`;
    said = `${agentName(stopped[0]!.author)} was stopped`;
  }
  else if (stopped.length > 1) warning = `${stopped.length} agents were stopped`;
  else if (holds > 0) warning = `Held up ${plural(holds, 'thing')}`;
  const closed = questions > 0 ? `Closed ${plural(questions, 'question')}` : '';
  return { why: warning || closed, warn: warning !== '', said, ...(phoneDetail ? { phoneDetail } : {}) };
}

/**
 * The toast after a batch: `taken` is how many threads the server says the
 * batch took (its answer's ids), and `rows` the list's rows for those as they
 * were before it (the window may not have every one: a thread that arrived
 * since its last read), which give the warning and the questions closed. In
 * the approved one-line toast style (`.product/approved/inbox-toast/`), short
 * enough for one line: the detail is the warning (or the questions closed)
 * when there is one, else the project. The rest ("Back when an agent
 * writes") is said only to a screen reader, through `speech`. `stayed`: threads the server left as they are, since an
 * agent wrote there after the press, said as the list's own Archive all says a refused one (bulkWrites.ts `bulkToast`).
 */
export function projectBatchToast(action: ProjectAction, projectName: string, taken: number, rows: readonly InboxListRow[], stayed = 0): ProjectBatchToast {
  if (stayed > 0) {
    if (taken === 0) return { lead: MOVED_ON, phoneLead: MOVED_ON, speech: MOVED_ON, icon: 'warn', wrap: true };
    const { why, said } = batchToastWhy(rows);
    const count = `${taken} of ${plural(taken + stayed, 'thread')}`;
    const left = didNotChange(stayed, MOVED_ON);
    const lead = action === 'read' ? `Marked ${count} read` : `Archived ${count}`;
    return { lead, phoneLead: action === 'read' ? `${count} read` : lead, detail: [why || projectName, left].join(' · '), speech: `${lead} in ${projectName}. ${[said || why, left].filter(Boolean).join('. ')}`, icon: 'warn', wrap: true };
  }
  const threads = plural(taken, 'thread');
  const { why, warn, said, phoneDetail } = batchToastWhy(rows);
  const back = action === 'read' ? 'Back when an agent writes' : 'Back when an agent writes there';
  const lead = action === 'read' ? `Marked ${threads} read` : `Archived ${threads}`;
  const detail = why || projectName;
  const speech = `${lead} in ${projectName}. ${said || why || back}.`;
  const phone = phoneDetail ? { phoneDetail } : {};
  if (action === 'read') return { lead, phoneLead: `${threads} read`, detail, ...phone, speech, icon: warn ? 'warn' : 'check' };
  return { lead, phoneLead: `Archived ${threads}`, detail, ...phone, speech, icon: warn ? 'warn' : 'archive' };
}

/** Part of a batch's toast: how many threads were left, and why. */
export const didNotChange = (n: number, why: string) => `${n} did not change: ${why}`;

/** A key for one batch, so a retried request answers what the first did (the server's `batch_id`). */
export function newBatchId(): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `b-${random}`;
}
