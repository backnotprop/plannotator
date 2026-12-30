/** A permission viewed outside its thread (Decide and the coordinator's chat).
 * Use the worker's actual launch for navigation, never the coordinator's. */
import { useState } from 'react';
import { INBOX_PERMISSION_FULL } from '@plannotator/core/inbox-permission';
import { inboxLaunchInRex, type InboxMessageWire, type InboxThread } from '@plannotator/core/inbox-types';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { whenTime } from '../format';
import { linkedMachineFacts } from '../inboxUrl';
import { usePhone } from '../phone';
import { isOthersPrompt, launchedAtOf } from '../thread/switchNotes';
import { PermissionCard } from './PermissionCard';

export function ThreadPermissionCard({ message, thread, machine, attachCommand, onChanged }: {
  message: InboxMessageWire;
  thread: InboxThread;
  machine: string | null;
  attachCommand?: string | null;
  onChanged: () => void | Promise<void>;
}) {
  const phone = usePhone();
  const [notice, setNotice] = useState('');
  const { launchedAt, otherPrompts } = launchedAtOf(thread.messages);
  const launch = isOthersPrompt(message, otherPrompts) ? null : launchedAt?.launch;
  const session = message.author.kind === 'agent' ? message.author.session : null;
  const fullUsed = thread.messages.some((m) => m.id !== message.id && m.author.kind === 'agent' && m.author.session === session && m.questions?.some((q) => q.state === 'sent' && q.answer?.selected.includes(INBOX_PERMISSION_FULL)));
  const by = message.questions?.[0]?.superseded_by?.message_id;
  const terminal = launch && !launch.deleted_at && !launch.boat ? {
    launch: launch.id,
    rex: inboxLaunchInRex(launch),
    opens: thread.agent_opens === true,
    copyAttach: attachCommand ? () => void copyTextToClipboard(attachCommand).then((ok) => setNotice(ok ? 'Attach command copied' : 'Could not copy the attach command')) : null,
  } : null;
  return (
    <>
      <PermissionCard message={message} projectFolder={thread.project.root_shown ?? thread.project.root} time={whenTime(message.created_at)} run={null} phone={phone} newest={false} arrived={false}
        followUp={by ? thread.messages.find((m) => m.id === by)?.body.trim() ?? null : null} terminal={terminal} fullUsed={fullUsed}
        machine={machine ? { id: machine, name: linkedMachineFacts(machine)?.name ?? 'the other computer' } : null} onChanged={onChanged} />
      {notice && <p role="status">{notice}</p>}
    </>
  );
}
