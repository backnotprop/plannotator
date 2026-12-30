/** What the introduction to several Inboxes draws (Intro.tsx): the person's own threads as they would sit in two. Pure. */
import { inboxGroupWaitsOnPerson, type InboxListSection } from '@plannotator/core/inbox-types';
import { introRows, type IntroRow } from '../listDefaultIntro';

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
  // On a phone, two near the top: the card covers the rest.
  const project = phone ? undefined : [...new Set(stays.map(projectOf))].find((id) => {
    const count = stays.filter((item) => projectOf(item) === id).length;
    return count > 1 && count <= 3 && count < stays.length - 1;
  });
  const goes = (item: IntroRow, at: number) => (project ? projectOf(item) === project : (phone ? [1, 2] : [1, 2, 4]).slice(0, third).includes(at));
  return { first: stays.map((item, at) => ({ ...item, goes: goes(item, at) })), other };
}

export function introWaits(rows: readonly IntroRow[]): { waiting: number; fresh: number } {
  return { waiting: rows.filter((item) => inboxGroupWaitsOnPerson(item.drawn)).length, fresh: rows.filter((item) => item.drawn === 'new').length };
}
