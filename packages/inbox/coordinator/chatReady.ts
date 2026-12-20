/**
 * A coordinator's chat is drawn once what is drawn in it has arrived: the coordinator's chunk (its first message, its
 * notices), the thread's files (drawn under its messages) and, while that message asks which agents to use, the agents
 * and the cloud accounts it names. All are asked for beside the thread's own
 * read, which the chat already waits for, so the chat is its final height from its first frame and a person who
 * scrolls to its end stays there. A chunk or a read that fails, or has not come after HOLD_MS
 * (a linked computer that is away), does not hold the chat: it draws as it did before.
 *
 * `marked`: the thread's read says it is a live coordinator's chat (`coordinator_chat`). The coordinators' record is
 * read only after the settings, so the thread's read can land first: without the record the chat would draw as an
 * ordinary thread and its first message and header come a moment later. A marked chat waits for the record's first read.
 */
import { useEffect, useState } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { SettingsModel } from '../api';
import { coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { heldComputers, readComputers } from './coordinatorComputers';
import { cloudLinkedUrl, cloudReachable, heldCloudLinked, readCloudLinked } from './cloudLinked';
import { useCloudAgentsOn } from '../cloud/cloudAgentsOn';
import { heldThreadFiles, readThreadFiles } from '../data/queries/files';
import { CoordinatorFirstPart, CoordinatorHeadPart, CoordinatorNoticePart, CoordinatorSidePart } from './coordinatorLazy';

/** The longest a chat waits for these before it draws without them. */
export const HOLD_MS = 4_000;
const PARTS = [CoordinatorFirstPart, CoordinatorNoticePart, CoordinatorHeadPart, CoordinatorSidePart];
const partsIn = () => PARTS.every((part) => part.isLoaded());
/** Asked for once per machine at a time: every pane of the same chat waits on the same read. */
const asking = new Map<string, Promise<unknown>>();

/** Its read marks the thread as a coordinator's chat, and the switch is not known to be off here. */
export const markedCoordinatorChat = (thread: InboxThread | null, threadId: string | null, settings: SettingsModel | null): boolean =>
  thread?.thread_id === threadId && thread?.coordinator_chat === true && settings?.experimental?.coordinator?.on !== false;

export function useCoordinatorChatReady(threadId: string | null, marked = false): boolean {
  const list = useCoordinators();
  const coordinator = coordinatorOfChat(list, threadId);
  // No thread: the pane drew this chat already (ThreadSlot), so it never waits again.
  const unread = marked && !!threadId && !coordinator && !list.on;
  const machine = coordinator?.machine ?? null;
  const agents = coordinator?.welcome === 'pending';
  const cloudOn = useCloudAgentsOn();
  const cloud = agents && cloudReachable(cloudOn, machine) ? cloudLinkedUrl(machine) : null;
  const missing = () => !partsIn() || !heldThreadFiles(threadId!) || (agents && !heldComputers(machine)) || (cloud !== null && heldCloudLinked(cloud) === undefined);
  const waiting = unread || (!!coordinator && missing());
  const [, setDone] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const key = coordinator ? `${coordinator.id}|${machine ?? ''}` : unread ? `chat|${threadId}` : null;
  useEffect(() => {
    if (!waiting || !key) return;
    let live = true;
    // The record's read redraws this (useCoordinators); it only has HOLD_MS to come.
    if (!coordinator) {
      const late = setTimeout(() => live && setFailed(key), HOLD_MS);
      return () => {
        live = false;
        clearTimeout(late);
      };
    }
    const read = agents && !heldComputers(machine)
      ? (asking.get(machine ?? '') ?? asking.set(machine ?? '', readComputers(machine).finally(() => asking.delete(machine ?? ''))).get(machine ?? '')!)
      : null;
    const files = heldThreadFiles(threadId!) ? null : readThreadFiles(threadId!);
    const linked = cloud !== null && heldCloudLinked(cloud) === undefined ? readCloudLinked(cloud) : null;
    const late = setTimeout(() => live && setFailed(key), HOLD_MS);
    Promise.all([...PARTS.map((part) => part.preload()), read, files, linked]).then(
      () => {
        if (!live) return;
        if (missing()) setFailed(key);
        else setDone((n) => n + 1);
      },
      () => live && setFailed(key),
    );
    return () => {
      live = false;
      clearTimeout(late);
    };
  }, [waiting, key, agents, machine, cloud]);
  return !waiting || failed === key;
}
