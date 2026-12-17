/** A coordinator's chat given to another agent (thread/switchNotes.ts): one quiet line, as a hand-off's, never "You". */
import { HostMark, Icon } from '../icons';
import { agentName } from '../tags';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { Tip } from '../components/Tip';

export function SwitchLine({ message, time, fullWhen }: { message: InboxMessageWire; time: string; fullWhen: string }) {
  const from = message.handoff?.from?.host ?? null;
  const to = message.to?.host ?? null;
  return (
    <div className="ib-tmove" data-thread-move="switch">
      <Icon name="swap" size={14} />
      <span className="ib-tmove-t">
        {from ? (
          <>
            Switched from <HostMark host={from} agent={message.handoff?.from?.session} noStatus />
            <b>{agentName(from)}</b> to{' '}
          </>
        ) : (
          'Switched to '
        )}
        <HostMark host={to} agent={message.to?.session} noStatus />
        <b>{agentName(to)}</b>
        <Tip content={fullWhen}>
          <span className="ib-tmove-tm"> · {time}</span>
        </Tip>
      </span>
    </div>
  );
}
