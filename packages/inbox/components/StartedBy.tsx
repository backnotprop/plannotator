import { isInboxCloudOwnPlace } from '@plannotator/core/inbox-cloud';
import type { InboxLaunchRecord, InboxThread } from '@plannotator/core/inbox-types';
import { selfMachineId } from '../inboxUrl';
import { startedWords } from '../scheduled/thread';
import { hostName } from './NewMessage';

/** Words with the names apart, so a long name is cut in its middle where it is drawn and read whole. */
export type FactWords = (string | { name: string; path?: true })[];

/**
 * How a thread started, for its Details: a launch "You started Claude Code in acme-api from Laptop" ("Routine · …",
 * "<coordinator> started …"); a coordinator's send to a running agent "Release week opened this thread with Grok helper
 * in ledger" (no place when it is a cloud agent's own home); the person's "You started this thread, to Claude Code in
 * harbor"; an agent's "Claude Code started this thread in harbor". `withName` names the other side as the To list does.
 */
export function startedLine(thread: InboxThread, launched: InboxLaunchRecord | null, withName: string | null, coordinatorChat: boolean): FactWords | null {
  const root = thread.messages[0];
  const project = { name: thread.project.name };
  if (launched && !launched.adopted_session) {
    const from = launched.from && launched.from.machine !== selfMachineId() ? [' from ', { name: launched.from.name }] : [];
    return [startedWords(root), coordinatorChat ? 'this chat' : hostName(launched.agent), ' in ', project, ...from];
  }
  if (!root || !withName) return null;
  const note = root.coordinator_note;
  if (note?.kind === 'send' && root.to) {
    const where = isInboxCloudOwnPlace(thread.project.root, root.to.session) ? [] : [' in ', project];
    return [note.name || 'Coordinator', ' opened this thread with ', { name: withName }, ...where];
  }
  if (root.started_by_person) return ['You started this thread, to ', { name: withName }, ' in ', project];
  if (root.author.kind === 'agent') return [{ name: withName }, ' started this thread in ', project];
  return null;
}
