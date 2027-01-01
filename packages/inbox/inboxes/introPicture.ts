/** What the introduction to several Inboxes draws (Intro.tsx): the person's own threads as they would sit in two, and examples for a third. Pure. */
import { inboxGroupWaitsOnPerson, type InboxListSection } from '@plannotator/core/inbox-types';
import { introRows, type IntroRow } from '../listDefaultIntro';
import { sampleRow } from '../sampleRow';

export interface IntroSplit {
  /** In the first Inbox, newest first; `goes`: moved to the other one in the picture. */
  first: (IntroRow & { goes: boolean })[];
  other: IntroRow[];
}

const projectOf = (item: IntroRow) => item.row.project.id;

export function introSplit(sections: readonly InboxListSection[], phone = false): IntroSplit {
  const rows = introRows(sections, 'all', undefined, 0);
  const third = Math.max(1, Math.floor(rows.length / 3));
  const stays = rows.slice(0, rows.length - third);
  const other = rows.slice(rows.length - third);
  // One project's rows go together where there is such a project; else a few from down the list.
  // On a phone, the top two: the card covers the rest.
  const project = phone ? undefined : [...new Set(stays.map(projectOf))].find((id) => {
    const count = stays.filter((item) => projectOf(item) === id).length;
    return count > 1 && count <= 3 && count < stays.length - 1;
  });
  const goes = (item: IntroRow, at: number) => (project ? projectOf(item) === project : (phone ? [0, 1] : [1, 2, 4]).slice(0, third).includes(at));
  return { first: stays.map((item, at) => ({ ...item, goes: goes(item, at) })), other };
}

export function introWaits(rows: readonly IntroRow[]): { waiting: number; fresh: number } {
  return { waiting: rows.filter((item) => inboxGroupWaitsOnPerson(item.drawn)).length, fresh: rows.filter((item) => item.drawn === 'new').length };
}

const HOUR = 3_600_000;

/** Personal finances in the picture. No thread of the person's would fit that name, so these are examples. */
export function introFinances(now: Date): IntroRow[] {
  const month = new Date(now.getFullYear(), now.getMonth() - 1, 1).toLocaleDateString('en-US', { month: 'long' });
  const example = (project: string, subject: string, line: string, host: string, hours: number): IntroRow => {
    const asks = line.startsWith('Asked: '), section = asks ? 'waiting' : 'quiet';
    return {
      drawn: section,
      row: sampleRow({
        thread_id: `intro-${subject}`,
        project_id: `intro-${project}`,
        project: { id: `intro-${project}`, name: project },
        author: { kind: 'agent', host, session: `intro-${subject}`, name: null },
        subject,
        latest_preview: line,
        section,
        waiting_on_person: asks,
        unread: asks,
        questions: { open: asks ? 1 : 0, picked: 0, stopped: false, holds_up: [], prompt: null },
        last_at: new Date(now.getTime() - hours * HOUR).toISOString(),
      }),
    };
  };
  return [
    example('taxes', 'Tax receipts', 'Asked: Count the home office?', 'claude-code', 0.2),
    example('budget', 'Unused subscriptions', 'Asked: Cancel these three?', 'codex', 1.1),
    example('budget', `${month} spending`, 'Groceries were up 12%.', 'claude-code', 3.4),
    example('savings', 'Savings rates compared', 'Two pay more than yours.', 'gemini', 26),
  ];
}
