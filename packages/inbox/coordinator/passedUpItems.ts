/**
 * The coordinator's passed-up items and where each stands now, as the Inbox says it (`now`,
 * packages/server/inbox-coordinator-brought.ts); from an older linked computer, which does not say it, read from the
 * worker threads the window holds. Kept out of PassedUp.tsx so the chat's "Only the questions" count can read them without the coordinator's chunk.
 */
import { useEffect } from 'react';
import { skipToken, useQueries } from '@tanstack/react-query';
import type { InboxCoordinator, InboxCoordinatorPassedUp } from '../../shared/inbox/coordinator-types';
import { passedUpNow, type PassedUpState } from '../../shared/inbox/coordinator-pass-up';
import type { HeldThread } from '../data/apply/record';
import { useInboxQueryClient } from '../data/client';
import { selfMachineId } from '../inboxUrl';
import { inboxKeys } from '../data/keys';
import { putThread, readThread, threadReadsOut } from '../data/queries/thread';

export type PassedUpItem = InboxCoordinatorPassedUp & { thread_id: string; from: string | null; /** The linked computer its thread lives on; null: this one. */ machine: string | null };

/** A held thread lives on its coordinator's computer, or on the one it was started on. */
const threadMachine = (coordinator: InboxCoordinator, entry: InboxCoordinator['managed'][number]): string | null => {
  const machine = entry.machine ?? coordinator.machine ?? null;
  return machine === selfMachineId() ? null : machine;
};

/** The items with a card of their own: not one the coordinator asks in its own words (`as`), whose card is that question. */
export function passedUpOf(coordinator: InboxCoordinator): PassedUpItem[] {
  return coordinator.managed
    .filter((m) => !m.released_at)
    .flatMap((m) => (m.passed_up ?? []).filter((p) => !p.as).map((p) => ({ ...p, thread_id: m.thread_id, from: p.from_message_id ?? m.from_message_id, machine: threadMachine(coordinator, m) })));
}

/** Whether it still waits for an answer: one picked is in the person's draft, out of the count as the chat's own picked question is. */
export const unanswered = (item: PassedUpItem): boolean => item.now?.state === 'waiting' && !item.now.picked;

export const PASSED_UP_READ_MS = 10_000;

/** Each item with its state; null only from an older linked computer, until its thread is read. */
export function usePassedUpStates(items: readonly PassedUpItem[]): { item: PassedUpItem; state: PassedUpState['state'] | null }[] {
  const client = useInboxQueryClient();
  const ids = [...new Set(items.filter((i) => !i.now).map((i) => i.thread_id))];
  const held = useQueries({ queries: ids.map((id) => ({ queryKey: inboxKeys.thread(id), queryFn: skipToken, notifyOnChangeProps: ['data' as const] })) });
  const threadOf = new Map(ids.map((id, i) => [id, (held[i]?.data as HeldThread | undefined)?.thread ?? null]));
  const missing = ids.filter((id) => !threadOf.get(id)).join(' ');
  useEffect(() => {
    if (!missing) return;
    const controller = new AbortController();
    // A card on screen may be reading it already (its effect runs first): one read is enough.
    for (const id of missing.split(' ')) {
      if (threadReadsOut(id) > 0) continue;
      readThread(id, PASSED_UP_READ_MS, controller.signal).then(
        (model) => !controller.signal.aborted && putThread(client, id, model),
        () => {},
      );
    }
    return () => controller.abort();
  }, [client, missing]);
  return items.map((item) => {
    if (item.now) return { item, state: item.now.state };
    const thread = threadOf.get(item.thread_id);
    return { item, state: thread ? passedUpNow(item, thread).state : null };
  });
}
