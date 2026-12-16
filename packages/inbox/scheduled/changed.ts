/**
 * A routine a paired cloud agent made or changed (`cloud_change`, packages/server/inbox-scheduled.ts): off until the
 * person turns it on. The words of the list's notice (ChangedLine.tsx), the table row's mark and the editor's "what
 * changed" (ChangedView.tsx), and the prompt's line diff. Pure.
 */
import { INBOX_HOST_NAMES } from '@plannotator/core/inbox-types';
import type { InboxScheduledBefore, InboxScheduledIfMissed, InboxScheduledRow } from '@plannotator/core/inbox-scheduled-types';
import { inboxScheduleWordsForPerson } from '@plannotator/core/inbox-scheduled-words';

type Changed = Pick<InboxScheduledRow, 'cloud_change'>;

/** A cloud agent's change waits for the person: the row's mark, and Turn on and Run show it first. */
export const cloudChanged = (row: Changed | null): boolean => !!row?.cloud_change;
/** The list's notice shows it: the person has not looked at the newest change yet. */
export const changeUnseen = (row: Changed): boolean => !!row.cloud_change && !row.cloud_change.seen_at;

/** The row's mark: "Changed by Night shift", "Made by Night shift". */
export const changedByWords = ({ cloud_change: change }: Changed): string => (change ? `${change.made ? 'Made' : 'Changed'} by ${change.by}` : '');

/** The table row's menu item and the notice's link: what opens the editor on the change. */
export const seeChangeWords = ({ cloud_change: change }: Changed): string => (change?.made ? 'See the routine' : 'See what changed');

/** The notice's sentence around the routine's name: "Night shift changed ‹Nightly build›, so it's off until you turn it on." */
export function noticeWords({ cloud_change: change }: Changed): { lead: string; tail: string } {
  if (!change) return { lead: '', tail: '' };
  return change.made ? { lead: `${change.by} made `, tail: ". It's off until you turn it on." } : { lead: `${change.by} changed `, tail: ", so it's off until you turn it on." };
}

/** The editor's first line over the change. */
export const headWords = ({ cloud_change: change }: Changed): string => (change ? `${change.by} ${change.made ? 'made' : 'changed'} this routine. It's off until you turn it on.` : '');

/** Under the first line when there is no earlier version to show against. */
export const wholeWords = ({ cloud_change: change }: Changed): string | null =>
  !change || change.before ? null : change.made ? 'Everything below is as it wrote it.' : "What it was before wasn't kept, so read all of it below.";

const MISSED: Record<InboxScheduledIfMissed, string> = { run_once: "Run once when I'm back", skip: 'Skip it' };
const runsAs = (r: Pick<InboxScheduledBefore, 'agent' | 'model' | 'effort'>) => [INBOX_HOST_NAMES[r.agent] ?? r.agent, r.model, r.effort].filter(Boolean).join(' · ');
const files = (paths: readonly string[]) => (paths.length === 0 ? 'None' : paths.map((path) => path.split('/').pop() || path).join(', '));
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export interface FieldChange {
  label: string;
  now: string;
  was: string;
}

/** Every field but the prompt that differs from what it was before the change, in the editor's own labels. */
export function fieldChanges(row: InboxScheduledRow): FieldChange[] {
  const was = row.cloud_change?.before;
  if (!was) return [];
  const out: FieldChange[] = [];
  if (was.name !== row.name) out.push({ label: 'Name', now: row.name, was: was.name });
  if (!same(was.schedule, row.schedule)) out.push({ label: 'Schedule', now: inboxScheduleWordsForPerson(row.schedule), was: inboxScheduleWordsForPerson(was.schedule) });
  if (was.if_missed !== row.if_missed) out.push({ label: 'If a run is missed', now: MISSED[row.if_missed], was: MISSED[was.if_missed] });
  if (!same(was.folder, row.folder)) out.push({ label: 'Repo or folder', now: row.folder_shown, was: was.folder_shown });
  if (runsAs(was) !== runsAs(row)) out.push({ label: 'Runs as', now: runsAs(row), was: runsAs(was) });
  if (!same(was.attachments, row.attachments)) out.push({ label: 'Files', now: files(row.attachments), was: files(was.attachments) });
  return out;
}

export type DiffLine = { op: 'same' | 'del' | 'add'; text: string } | { op: 'gap'; count: number };

/** Past this many line pairs the diff is not worked out: the whole old prompt, then the whole new one. */
const DIFF_CELLS = 250_000;

/**
 * The prompt's line diff, old to new (the longest common run of lines), with unchanged stretches folded to
 * `context` lines each side of a change. No change: an empty list.
 */
export function promptDiff(was: string, now: string, context = 2): DiffLine[] {
  if (was === now) return [];
  const a = was.split('\n');
  const b = now.split('\n');
  let lines: { op: 'same' | 'del' | 'add'; text: string }[];
  if (a.length * b.length > DIFF_CELLS) lines = [...a.map((text) => ({ op: 'del' as const, text })), ...b.map((text) => ({ op: 'add' as const, text }))];
  else {
    // keep[i][j]: the longest common run of a[i..] and b[j..].
    const keep = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) keep[i]![j] = a[i] === b[j] ? keep[i + 1]![j + 1]! + 1 : Math.max(keep[i + 1]![j]!, keep[i]![j + 1]!);
    lines = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        lines.push({ op: 'same', text: a[i]! });
        i++;
        j++;
      } else if (j < b.length && (i === a.length || keep[i]![j + 1]! >= keep[i + 1]![j]!)) lines.push({ op: 'add', text: b[j++]! });
      else lines.push({ op: 'del', text: a[i++]! });
    }
    // Removed lines before the added ones that take their place.
    for (let k = 1; k < lines.length; k++) {
      if (lines[k]!.op === 'del' && lines[k - 1]!.op === 'add') {
        let start = k - 1;
        while (start > 0 && lines[start - 1]!.op === 'add') start--;
        const moved = lines.splice(k, 1)[0]!;
        lines.splice(start, 0, moved);
      }
    }
  }
  const near = lines.map((_, k) => lines.slice(Math.max(0, k - context), k + context + 1).some((line) => line.op !== 'same'));
  const out: DiffLine[] = [];
  for (let k = 0; k < lines.length; k++) {
    if (near[k]) out.push(lines[k]!);
    else if (out.at(-1)?.op === 'gap') (out.at(-1) as { count: number }).count++;
    else out.push({ op: 'gap', count: 1 });
  }
  return out;
}
