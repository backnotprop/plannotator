/**
 * A coordinator's chat is drawn once what is drawn in it has arrived: the coordinator's chunk (its first message, its
 * notices) and, while that message asks which agents to use, the agents. Both are asked for beside the thread's own
 * read, which the chat already waits for, so the chat is its final height from its first frame and a person who
 * scrolls to its end stays there. A chunk or a read that fails does not hold the chat: it draws as it did before.
 */
import { useEffect, useState } from 'react';
import { coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { heldComputers, readComputers } from './coordinatorComputers';
import { CoordinatorFirstPart, CoordinatorHeadPart, CoordinatorNoticePart, CoordinatorSidePart } from './coordinatorLazy';

const PARTS = [CoordinatorFirstPart, CoordinatorNoticePart, CoordinatorHeadPart, CoordinatorSidePart];
const partsIn = () => PARTS.every((part) => part.isLoaded());
/** Asked for once per machine at a time: every pane of the same chat waits on the same read. */
const asking = new Map<string, Promise<unknown>>();

export function useCoordinatorChatReady(threadId: string | null): boolean {
  const coordinator = coordinatorOfChat(useCoordinators(), threadId);
  const machine = coordinator?.machine ?? null;
  const agents = coordinator?.welcome === 'pending';
  const waiting = !!coordinator && (!partsIn() || (agents && !heldComputers(machine)));
  const [, setDone] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const key = coordinator ? `${coordinator.id}|${machine ?? ''}` : null;
  useEffect(() => {
    if (!waiting || !key) return;
    let live = true;
    const read = agents && !heldComputers(machine)
      ? (asking.get(machine ?? '') ?? asking.set(machine ?? '', readComputers(machine).finally(() => asking.delete(machine ?? ''))).get(machine ?? '')!)
      : null;
    Promise.all([...PARTS.map((part) => part.preload()), read]).then(
      () => {
        if (!live) return;
        if (partsIn() && (!agents || heldComputers(machine))) setDone((n) => n + 1);
        else setFailed(key);
      },
      () => live && setFailed(key),
    );
    return () => {
      live = false;
    };
  }, [waiting, key, agents, machine]);
  return !waiting || failed === key;
}
