/**
 * The person moves threads to another Inbox (`POST /api/inbox/threads/inbox`): the rows go at once, each computer is
 * asked for its own threads, and Undo takes the whole move back. A move held for a computer that is away is made.
 */
import { plural } from '@plannotator/core/inbox-format';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { newUuid } from '@plannotator/ui/utils/uuid';
import type { InboxDef } from '../../shared/inbox/inbox-set';
import { post } from '../api';
import { hasMachineMark, inboxUrl, machineOf } from '../inboxUrl';
import { heldCopy, InboxHeldError } from '../outboxReceipt';
import { inboxOfRow, place } from './current';
import { keepFocus, keepFocusInList } from './focus';
import { failedInbox, sayInbox } from './useInboxes';

interface Answer {
  moved: { id: string; from: string }[];
  /** `why`: "moved_again", "not_here", or one this window does not know. */
  skipped: { id: string; why: string }[];
}

/** Its computer keeps several Inboxes. */
export const canMove = (row: InboxListRow): boolean => hasMachineMark(machineOf(row.thread_id), 'inboxes');

const ask = (machine: string | null, body: Record<string, unknown>) => post<Answer>(inboxUrl('/threads/inbox', undefined, machine), body);
const heldFor = (cause: unknown): string => {
  if (cause instanceof InboxHeldError) return cause.machine?.name ?? 'the other machine';
  throw cause;
};

/** `along`: the rows known to go with them, a coordinator's threads. `lead`: what the toast says of `n` moved. */
export async function moveThreads(asked: readonly InboxListRow[], along: readonly InboxListRow[], to: InboxDef, lead: (n: number) => string): Promise<void> {
  const going = asked.filter((row) => canMove(row) && inboxOfRow(row) !== to.id);
  if (going.length === 0) return;
  const move = newUuid();
  const from = new Map([...going, ...along.filter((row) => inboxOfRow(row) !== to.id)].map((row) => [row.thread_id, { inbox: inboxOfRow(row), moved: row.moved ?? null }]));
  keepFocusInList([...from.keys()]);
  place([...from].map(([id, was]) => [id, { inbox: to.id, over: [was.moved] }] as const));

  const byMachine = new Map<string | null, InboxListRow[]>();
  for (const row of going) byMachine.set(machineOf(row.thread_id), [...(byMachine.get(machineOf(row.thread_id)) ?? []), row]);
  const failed: unknown[] = [];
  let held: string | null = null;
  let left = 0;
  let went = 0;
  await Promise.all(
    [...byMachine].map(async ([machine, rows]) => {
      const back = (ids: Iterable<string>) => place([...ids].map((id) => [id, null] as const));
      try {
        const answer = await ask(machine, { items: rows.map((row) => ({ id: row.thread_id, after: row.moved ?? null })), inbox: to.id, move });
        back(answer.skipped.map((one) => one.id));
        left += answer.skipped.length;
        went += answer.moved.filter(({ id }) => id.startsWith('msg_') && !rows.some((row) => row.thread_id === id)).length;
      } catch (cause) {
        try {
          held = heldFor(cause);
        } catch {
          back(rows.length === going.length ? from.keys() : rows.map((row) => row.thread_id));
          left += rows.length;
          failed.push(cause);
        }
      }
    }),
  );
  const made = going.length - left;
  if (made === 0) return void (failed.length > 0 ? failedInbox(failed[0]) : sayInbox({ icon: 'warn', lead: 'Not moved', detail: 'It was just moved from another window', final: true }));

  const undone = newUuid();
  const undo = async () => {
    keepFocus();
    place([...from].map(([id, was]) => [id, { inbox: was.inbox, over: [was.moved, move] }] as const));
    const asks = [...new Set([null, ...byMachine.keys()])].map((machine) => ask(machine, { undo: move, move: undone }).catch(heldFor));
    try {
      await Promise.all(asks);
    } catch (cause) {
      place([...from.keys()].map((id) => [id, null] as const));
      failedInbox(cause);
    }
  };
  const detail = left > 0 ? `${left} not moved` : went > 0 ? `${plural(went, 'thread')} went with it` : null;
  sayInbox(heldCopy({ icon: held ? 'clock' : 'check', lead: `${lead(made)} to ${to.name}`, ...(detail ? { detail } : {}), onUndo: undo }, held), 6000);
}
