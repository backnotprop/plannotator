import { isInboxCloudOwnPlace } from '@plannotator/core/inbox-cloud';
import { inboxHostName as hostName, inboxLaunchInOrca, inboxLaunchInT3, type InboxLaunchRecord, type InboxThread } from '@plannotator/core/inbox-types';
import { selfMachineId } from '../inboxUrl';
import { startedWords } from '../scheduled/thread';
import { tildePath } from '@plannotator/core/inbox-format';
import { shortLaunchModel } from '../compose/launchChoice';
import { plural } from '../format';
import { firstWindow } from '../panes/firstWindow';
import { spanWords } from '../thread/helpers';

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

export type ThreadFactsInput = {
  thread: InboxThread;
  launched: InboxLaunchRecord | null;
  withName: string | null;
  coordinatorChat: boolean;
  home: string | null | undefined;
};

/**
 * What the thread's top no longer says, in reading order: how it started, its folder, the permissions and model it
 * started with, how many messages over what time. A linked computer's older Inbox may send no launch: what it sent shows.
 */
export function threadFacts({ thread, launched, withName, coordinatorChat, home }: ThreadFactsInput): FactWords[] {
  const facts: (FactWords | null | false)[] = [startedLine(thread, launched, withName, coordinatorChat)];
  const folder = launched?.folder || thread.project.root;
  if (folder) facts.push([{ name: tildePath(folder, home), path: true }]);
  if (launched) {
    const inT3 = inboxLaunchInT3(launched);
    if (launched.full_permissions) facts.push(['Full permissions']);
    else if (launched.agent === 'claude-code' && !inT3) facts.push([launched.own_mode ? 'Your default mode' : 'Auto mode']);
    if (inboxLaunchInOrca(launched)) facts.push(['In Orca']);
    const model = inT3 ? launched.inner?.model : launched.model ? shortLaunchModel(launched.model) : null;
    const choice = [model, !inT3 && launched.effort ? `${launched.effort} effort` : null, inT3 ? null : launched.primary_agent].filter(Boolean).join(', ');
    if (inT3) facts.push([`In T3 Code${choice ? `, ${choice}` : ''}`]);
    else if (choice) facts.push([choice]);
  }
  const last = thread.messages[thread.messages.length - 1];
  if (thread.messages[0] && last) facts.push([`${plural(firstWindow(thread)?.total ?? thread.messages.length, 'message')}, ${spanWords(thread.messages[0].created_at, last.created_at)}`]);
  return facts.filter((fact): fact is FactWords => !!fact && fact.some((part) => (typeof part === 'string' ? part.trim() : part.name)));
}
