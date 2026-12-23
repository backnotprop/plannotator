/**
 * The line at a thread's end while one of its agents moves to boat or comes back (server inbox-cloud-move.ts), as the
 * Cloud agents proposal draws it: "Moving Claude Code to boat… It finishes this turn here, then the branch, 3
 * uncommitted files and the conversation go with it." with Cancel. A move that stopped says why, with Try again.
 */
import type { InboxAgent } from '@plannotator/core/inbox-types';
import { useEffect, useState } from 'react';
import { inboxAgentsNow, onInboxAgentsSet } from '../agentsList';
import { agentHostName } from '../agents/model';
import { postCloudMove, type CloudMoveAction } from '../data/actions/cloudMove';
import { Icon } from '../icons';
import { machineOf, selfMachineId } from '../inboxUrl';
import { CloudAccountMark } from './accountMarks';

const files = (n: number) => `${n} uncommitted file${n === 1 ? '' : 's'}`;

/** `threadId`'s agents moving now, on the thread's own machine (`machineOf`: null for this Inbox's). */
const movingIn = (threadId: string): InboxAgent[] => {
  const machine = machineOf(threadId);
  const self = selfMachineId();
  const group = (inboxAgentsNow() ?? []).find((g) => (g.machine ?? self) === (machine ?? self));
  return (group?.agents ?? []).filter((agent) => agent.moved?.thread_id === threadId && agent.moved.state !== 'there');
};

/** Drawn again only when a move of this thread's changes, never for the list's other news. */
export function CloudMoveLive({ threadId }: { threadId: string }) {
  const [here, setHere] = useState(() => movingIn(threadId));
  useEffect(() => {
    let key = '';
    const read = () => {
      const next = movingIn(threadId);
      const nextKey = JSON.stringify(next.map((a) => [a.session, a.moved]));
      if (nextKey === key) return;
      key = nextKey;
      setHere(next);
    };
    read();
    return onInboxAgentsSet(read);
  }, [threadId]);
  const machine = machineOf(threadId);
  return (
    <>
      {here.map((agent) => (
        <MoveLine key={agent.session} agent={agent} machine={machine} />
      ))}
    </>
  );
}

function MoveLine({ agent, machine }: { agent: InboxAgent; machine: string | null }) {
  const moved = agent.moved!;
  const [busy, setBusy] = useState(false);
  const name = agentHostName(agent.host, agent.runtime);
  const act = (action: CloudMoveAction) => {
    setBusy(true);
    postCloudMove(agent.session, machine, action, action === 'move' ? moved.thread_id : undefined).finally(() => setBusy(false));
  };
  const goes = moved.branch ? `the branch${moved.uncommitted ? `, ${files(moved.uncommitted)}` : ''} and the conversation` : 'its work and the conversation';
  return (
    <div className="ib-tmove ib-cmove" data-cloud-move={moved.state} role="status">
      {moved.state === 'back' ? (
        <Icon name="laptop" size={14} />
      ) : (
        <span className="ib-tmove-mark">
          <CloudAccountMark provider="boat" />
        </span>
      )}
      <span className="ib-tmove-t">
        {moved.state === 'moving' && (
          <>
            Moving {name} to <b>boat</b>… It finishes this turn here, then {goes} go with it.
          </>
        )}
        {moved.state === 'back' && (
          <>
            Bringing {name} back to <b>{moved.home}</b>…
          </>
        )}
        {moved.state === 'failed' && moved.error}
      </span>
      {moved.state === 'moving' && (
        <button type="button" className="ib-cmove-b" disabled={busy} onClick={() => act('move-cancel')}>
          Cancel
        </button>
      )}
      {moved.state === 'failed' && (
        <>
          <button type="button" className="ib-cmove-b" disabled={busy} onClick={() => act('move')}>
            Try again
          </button>
          <button type="button" className="ib-cmove-b" disabled={busy} onClick={() => act('move-cancel')}>
            Dismiss
          </button>
        </>
      )}
    </div>
  );
}
